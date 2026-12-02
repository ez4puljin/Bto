import { FacebookGraphClient, isMetaPictureLink } from './facebook-graph.client';

describe('Facebook profile pictures', () => {
  it('fetches only https links on Meta’s own hosts', () => {
    expect(
      isMetaPictureLink('https://platform-lookaside.fbsbx.com/platform/profilepic/?eai=1'),
    ).toBe(true);
    expect(isMetaPictureLink('https://scontent.xx.fbcdn.net/v/t1/p.jpg')).toBe(true);
    expect(isMetaPictureLink('http://platform-lookaside.fbsbx.com/p')).toBe(false);
    expect(isMetaPictureLink('https://fbsbx.com.evil.example/p')).toBe(false);
    expect(isMetaPictureLink('https://evilfbsbx.com/p')).toBe(false);
    expect(isMetaPictureLink('https://platform-lookaside.fbsbx.com:8443/p')).toBe(false);
    expect(isMetaPictureLink('https://127.0.0.1/p')).toBe(false);
    expect(isMetaPictureLink('')).toBe(false);
  });

  it('returns the picture, or null when Meta refuses the profile', async () => {
    const image = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
    const ok = new FacebookGraphClient('token', (url) =>
      Promise.resolve(
        url.startsWith('https://graph.facebook.com/')
          ? new Response(JSON.stringify({ profile_pic: 'https://x.fbsbx.com/p' }))
          : new Response(image, { headers: { 'content-type': 'image/jpeg' } }),
      ),
    );
    const picture = await ok.personPicture('42');
    expect(picture?.contentType).toBe('image/jpeg');
    expect(picture?.bytes.length).toBe(4);

    const refused = new FacebookGraphClient('token', () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { message: 'no', code: 100 } }), { status: 400 }),
      ),
    );
    await expect(refused.personPicture('42')).resolves.toBeNull();
  });
});
