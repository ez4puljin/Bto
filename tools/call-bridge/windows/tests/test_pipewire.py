"""The `pipewire` mode (the bridge on the Linux server): finding the call's Bluetooth nodes, putting
the phone's card in a call profile, and the agent's voice paced in real time."""

from __future__ import annotations

import asyncio
import json
import time

import numpy as np
import pytest

from btobridge.audio import open_audio
from btobridge.config import Config
from btobridge.phone import ROUTES
from btobridge.pipewire import PipeWireAudio, call_nodes, call_profile_commands

PHONE = "AA:BB:CC:11:22:33"


def node(name: str, media: str, profile: str = "headset-head-unit") -> dict:
    return {
        "type": "PipeWire:Interface:Node",
        "info": {"props": {"node.name": name, "media.class": media, "api.bluez5.profile": profile}},
    }


DUMP = [
    {"type": "PipeWire:Interface:Device", "info": {"props": {"device.name": "bluez_card.AA_BB_CC_11_22_33"}}},
    node("alsa_output.pci-0000_00_1f.3.analog-stereo", "Audio/Sink", ""),
    node("bluez_output.AA_BB_CC_11_22_33.a2dp-sink", "Audio/Sink", "a2dp-sink"),
    node("bluez_input.AA_BB_CC_11_22_33.0", "Audio/Source"),
    node("bluez_output.AA_BB_CC_11_22_33.1", "Audio/Sink"),
]


def test_finds_the_call_nodes_and_not_a2dp() -> None:
    assert call_nodes(DUMP) == ("bluez_input.AA_BB_CC_11_22_33.0", "bluez_output.AA_BB_CC_11_22_33.1")
    assert call_nodes(DUMP, PHONE.lower()) == call_nodes(DUMP)
    assert call_nodes(DUMP, "11:11:11:11:11:11") is None
    assert call_nodes(DUMP[:3]) is None


def test_switches_only_a_card_not_in_a_call_profile() -> None:
    cards = [
        {
            "name": "bluez_card.AA_BB_CC_11_22_33",
            "active_profile": "a2dp-source",
            "profiles": {"a2dp-source": {}, "audio-gateway": {}, "off": {}},
        },
        {"name": "bluez_card.99_99_99_99_99_99", "active_profile": "audio-gateway", "profiles": {"audio-gateway": {}}},
        {"name": "alsa_card.pci", "active_profile": "output", "profiles": {"output": {}}},
    ]
    assert call_profile_commands(cards) == [
        ["pactl", "set-card-profile", "bluez_card.AA_BB_CC_11_22_33", "audio-gateway"]
    ]
    assert call_profile_commands(cards, "99:99:99:99:99:99") == []


def test_the_mode_answers_on_bluetooth() -> None:
    config = Config(server="http://127.0.0.1", key="bpl_1_" + "a" * 30, mode="pipewire")
    assert config.problems() == []
    assert isinstance(open_audio(config), PipeWireAudio)
    assert ROUTES["pipewire"] == "BLUETOOTH"


def test_waits_for_the_nodes_and_switches_the_profile_once() -> None:
    calls: list[list[str]] = []
    dumps = iter([[], [], DUMP])

    async def runner(argv: list[str]) -> tuple[int, str]:
        calls.append(argv)
        if argv[0] == "pw-dump":
            return 0, json.dumps(next(dumps))
        if argv[:3] == ["pactl", "-f", "json"]:
            return 0, json.dumps(
                [{"name": "bluez_card.AA_BB_CC_11_22_33", "active_profile": "off", "profiles": {"audio-gateway": {}}}]
            )
        return 0, ""

    audio = PipeWireAudio(PHONE, runner=runner, nodes_wait_s=2)
    assert asyncio.run(audio.find_nodes())[0].startswith("bluez_input.")
    assert [argv for argv in calls if argv[:2] == ["pactl", "set-card-profile"]] == [
        ["pactl", "set-card-profile", "bluez_card.AA_BB_CC_11_22_33", "audio-gateway"]
    ]


def test_gives_up_when_the_phone_never_moves_the_call_to_bluetooth() -> None:
    async def runner(argv: list[str]) -> tuple[int, str]:
        return 0, "[]"

    audio = PipeWireAudio(runner=runner, nodes_wait_s=0.3)
    with pytest.raises(RuntimeError):
        asyncio.run(audio.find_nodes())


def test_queues_resampled_audio_and_flushes_it() -> None:
    audio = PipeWireAudio()
    audio._written_until = time.monotonic()
    pcm = np.zeros(1600, dtype=np.int16).tobytes()  # 100 ms at 16 kHz
    audio.play(pcm, 16000)
    assert 95 <= audio.pending_ms() <= 105
    audio.play(np.zeros(2400, dtype=np.int16).tobytes(), 24000)  # 100 ms more at 24 kHz
    assert 180 <= audio.pending_ms() <= 210
    audio.flush()
    assert audio.pending_ms() < 1
