"""The `pipewire` audio mode: the bridge on the Linux server, the line's phone its Bluetooth headset.

The server's Bluetooth is a hands-free unit (HFP HF, PipeWire's `hfp_hf` role, on by default in
WirePlumber 0.5) for the phone, the way a car kit is. When the phone answers a call the PC asked
for and moves its audio to Bluetooth, PipeWire opens the call's two streams as nodes:

- `bluez_input.<address>…` (a source): what the caller says;
- `bluez_output.<address>…` (a sink): what the caller hears.

The caller's voice is read with `pw-record` from the source; the agent's voice is written with
`pw-play` into the sink. PipeWire converts rates and formats, so both pipes carry 16-bit mono PCM
at the rates the conversation uses. Nothing else plays into the sink, so there is no echo to
cancel beyond what the phone's own call processing does.

No PortAudio, no loopback and no virtual cable: only `pw-dump`, `pw-record`, `pw-play` and
`pactl` (pipewire-pulse), all in Ubuntu's `pipewire-bin` / `pulseaudio-utils`. The processes run as
the user whose PipeWire session owns Bluetooth audio.
"""

from __future__ import annotations

import asyncio
import json
import logging
import shutil
import subprocess
import time
from typing import Any, Awaitable, Callable

import numpy as np

from .dsp import Resampler

log = logging.getLogger("btobridge.pipewire")

#: The rate the agent's voice is written at; the conversation's PCM is resampled to it.
PLAY_RATE = 16000
#: The writer keeps this much written ahead of real time: enough to never starve the sink, little
#: enough that a flush (the caller interrupting) is heard at once.
LEAD_MS = 80
FRAME_MS = 20
#: How long `start` waits for the call's Bluetooth nodes to appear after the phone answered.
NODES_WAIT_S = 4.0

#: The card profiles in which a phone's call audio flows, by the name PipeWire gives them.
CALL_PROFILES = ("audio-gateway", "headset-head-unit", "headset-head-unit-msbc", "headset-head-unit-cvsd")

#: (argv) -> (exit code, stdout): runs a short command; replaced by the tests.
Runner = Callable[[list[str]], Awaitable[tuple[int, str]]]


async def run(argv: list[str]) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(
        *argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
    )
    out, _ = await proc.communicate()
    return proc.returncode or 0, out.decode("utf-8", "replace")


def missing_tools() -> list[str]:
    """The programs this mode needs that are not on the PATH."""
    return [tool for tool in ("pw-dump", "pw-record", "pw-play", "pactl") if shutil.which(tool) is None]


def _address_key(address: str | None) -> str | None:
    """«AA:BB:CC:DD:EE:FF» → «AA_BB_CC_DD_EE_FF», as PipeWire writes it in node names."""
    if not address:
        return None
    return address.strip().upper().replace(":", "_")


def call_nodes(dump: list[dict[str, Any]], address: str | None = None) -> tuple[str, str] | None:
    """From `pw-dump`'s objects: (source, sink) node names of a Bluetooth call, the phone's when
    `address` is given, or None while they are not there. A2DP nodes are not a call's."""
    want = _address_key(address)
    sources: list[str] = []
    sinks: list[str] = []
    for obj in dump:
        if obj.get("type") != "PipeWire:Interface:Node":
            continue
        props = ((obj.get("info") or {}).get("props")) or {}
        name = str(props.get("node.name") or "")
        if want and want not in name.upper():
            continue
        profile = str(props.get("api.bluez5.profile") or "")
        if profile.startswith("a2dp"):
            continue
        media = props.get("media.class")
        if name.startswith("bluez_input.") and media == "Audio/Source":
            sources.append(name)
        elif name.startswith("bluez_output.") and media == "Audio/Sink":
            sinks.append(name)
    if not sources or not sinks:
        return None
    return sources[0], sinks[0]


def call_profile_commands(cards: list[dict[str, Any]], address: str | None = None) -> list[list[str]]:
    """`pactl set-card-profile` for each Bluetooth card (the phone's when `address` is given) that is
    not yet in a profile carrying a call: the first such profile it offers."""
    want = _address_key(address)
    commands: list[list[str]] = []
    for card in cards:
        name = str(card.get("name") or "")
        if not name.startswith("bluez_card.") or (want and want not in name.upper()):
            continue
        active = str(card.get("active_profile") or "")
        if active in CALL_PROFILES:
            continue
        offered = card.get("profiles") or {}
        names = list(offered.keys()) if isinstance(offered, dict) else []
        for profile in CALL_PROFILES:
            if profile in names:
                commands.append(["pactl", "set-card-profile", name, profile])
                break
    return commands


class PipeWireAudio:
    """The call's audio through the server's Bluetooth (see the module's notes)."""

    def __init__(
        self,
        address: str | None = None,
        *,
        runner: Runner = run,
        nodes_wait_s: float = NODES_WAIT_S,
    ) -> None:
        self.address = address
        self._run = runner
        self._nodes_wait_s = nodes_wait_s
        self._rec: asyncio.subprocess.Process | None = None
        self._play: asyncio.subprocess.Process | None = None
        self._tasks: list[asyncio.Task[None]] = []
        self._buffer = bytearray()
        self._resampler: Resampler | None = None
        self._source_rate = 0
        self._written_until = 0.0  # monotonic time up to which audio was written

    async def _json(self, argv: list[str]) -> list[dict[str, Any]]:
        code, out = await self._run(argv)
        if code != 0:
            return []
        try:
            value = json.loads(out or "[]")
        except ValueError:
            return []
        return value if isinstance(value, list) else []

    async def find_nodes(self) -> tuple[str, str]:
        """The call's nodes, switching the phone's card to a call profile if it is not in one."""
        deadline = time.monotonic() + self._nodes_wait_s
        switched = False
        while True:
            nodes = call_nodes(await self._json(["pw-dump"]), self.address)
            if nodes:
                return nodes
            if not switched:
                switched = True
                for argv in call_profile_commands(
                    await self._json(["pactl", "-f", "json", "list", "cards"]), self.address
                ):
                    await self._run(argv)
            if time.monotonic() >= deadline:
                raise RuntimeError("the call's Bluetooth audio did not appear on the server")
            await asyncio.sleep(0.2)

    async def start(self, on_mic: Callable[[np.ndarray], None], mic_rate: int) -> None:
        source, sink = await self.find_nodes()
        log.info("call audio: bluetooth nodes found")
        common = ["--format", "s16", "--channels", "1", "--latency", "20ms"]
        self._rec = await asyncio.create_subprocess_exec(
            "pw-record", "--target", source, "--rate", str(mic_rate), *common, "-",
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
        self._play = await asyncio.create_subprocess_exec(
            "pw-play", "--target", sink, "--rate", str(PLAY_RATE), *common, "-",
            stdin=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
        self._written_until = time.monotonic()
        self._tasks = [
            asyncio.create_task(self._read(on_mic, mic_rate)),
            asyncio.create_task(self._write()),
        ]

    async def _read(self, on_mic: Callable[[np.ndarray], None], mic_rate: int) -> None:
        assert self._rec and self._rec.stdout
        block = mic_rate * FRAME_MS // 1000 * 2
        while True:
            data = await self._rec.stdout.readexactly(block) if block else b""
            on_mic(np.frombuffer(data, dtype=np.int16).copy())

    async def _write(self) -> None:
        """Real-time pacing: never more than LEAD_MS written ahead; silence when nothing is queued,
        so the sink never underruns into clicks."""
        assert self._play and self._play.stdin
        frame = PLAY_RATE * FRAME_MS // 1000 * 2
        silence = bytes(frame)
        while True:
            now = time.monotonic()
            if self._written_until < now:
                self._written_until = now
            if self._written_until - now >= LEAD_MS / 1000:
                await asyncio.sleep(FRAME_MS / 1000 / 2)
                continue
            chunk = bytes(self._buffer[:frame])
            del self._buffer[:frame]
            if len(chunk) < frame:
                chunk += silence[len(chunk):]
            self._play.stdin.write(chunk)
            await self._play.stdin.drain()
            self._written_until += FRAME_MS / 1000

    def play(self, pcm: bytes, rate: int) -> None:
        if self._resampler is None or self._source_rate != rate:
            self._resampler = Resampler(rate, PLAY_RATE)
            self._source_rate = rate
        samples = self._resampler.process(np.frombuffer(pcm, dtype=np.int16))
        self._buffer.extend(samples.tobytes())

    def flush(self) -> None:
        self._buffer.clear()

    def pending_ms(self) -> float:
        ahead = max(0.0, self._written_until - time.monotonic()) * 1000
        return len(self._buffer) / 2 / PLAY_RATE * 1000 + ahead

    async def close(self) -> None:
        for task in self._tasks:
            task.cancel()
        for task in self._tasks:
            try:
                await task
            except (asyncio.CancelledError, asyncio.IncompleteReadError, ConnectionError):
                pass
            except Exception:  # noqa: BLE001 - closing: never raise past the call's end
                log.exception("call audio task ended badly")
        self._tasks = []
        for proc in (self._rec, self._play):
            if proc and proc.returncode is None:
                proc.terminate()
                try:
                    await asyncio.wait_for(proc.wait(), 2)
                except asyncio.TimeoutError:
                    proc.kill()
        self._rec = None
        self._play = None
        self._buffer.clear()
