export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const rawId = (req.query && req.query.id) ? String(req.query.id).trim() : '';
  const rawUrl = (req.query && req.query.url) ? String(req.query.url).trim() : '';

  const extractId = (input) => {
    if (!input) return null;
    if (/^[\w-]{11}$/.test(input)) return input;
    const m = input.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|live\/|shorts\/)|studio\.youtube\.com\/video\/)([\w-]{11})/);
    if (m && m[1]) return m[1];
    try {
      const u = new URL(input);
      const v = u.searchParams.get('v');
      if (v && /^[\w-]{11}$/.test(v)) return v;
    } catch (_) {}
    return null;
  };

  const id = extractId(rawId || rawUrl);
  if (!id) {
    return res.status(400).json({ ok: false, error: '유효한 유튜브 영상 ID 또는 URL이 필요합니다.' });
  }

  const result = {
    ok: false,
    id,
    title: '',
    author: '',
    lengthSeconds: 0,
    playableInEmbed: true,
    status: 'UNKNOWN',
    reason: '',
    thumbnail: `https://img.youtube.com/vi/${id}/hqdefault.jpg`,
    captions: []
  };

  // 1. Fetch YouTube watch page for full player metadata & caption tracks
  try {
    const watchRes = await fetch(`https://www.youtube.com/watch?v=${id}&hl=ko`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7'
      }
    });
    if (watchRes.ok) {
      const html = await watchRes.text();
      const match = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});/);
      if (match && match[1]) {
        const player = JSON.parse(match[1]);
        const playability = player.playabilityStatus || {};
        const details = player.videoDetails || {};

        result.status = playability.status || 'UNKNOWN';
        result.reason = playability.reason || (Array.isArray(playability.messages) ? playability.messages[0] : '') || '';
        result.playableInEmbed = playability.playableInEmbed !== false && result.status === 'OK';
        result.title = details.title || '';
        result.author = details.author || '';
        result.lengthSeconds = parseInt(details.lengthSeconds || '0', 10) || 0;
        if (result.title || result.status === 'OK') {
          result.ok = true;
        }

        // Try fetching Korean/English captions if available
        const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
        const koTrack = tracks.find(t => (t.languageCode || '').startsWith('ko')) || tracks[0];
        if (koTrack && koTrack.baseUrl) {
          try {
            const capRes = await fetch(`${koTrack.baseUrl}&fmt=json3`);
            if (capRes.ok) {
              const capJson = await capRes.json();
              const events = capJson.events || [];
              const parsedCaptions = [];
              for (const ev of events) {
                if (!ev.segs) continue;
                const txt = ev.segs.map(s => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
                if (!txt || txt === '\n') continue;
                parsedCaptions.push({
                  start: Math.floor((ev.tStartMs || 0) / 1000),
                  dur: Math.max(1, Math.round((ev.dDurationMs || 3000) / 1000)),
                  text: txt
                });
              }
              result.captions = parsedCaptions.slice(0, 400);
            }
          } catch (_) {
            // Caption fetch is best-effort
          }
        }
      }
    }
  } catch (err) {
    result.watchError = err.message;
  }

  // 2. Fallback to YouTube oEmbed if watch page didn't return title
  if (!result.title) {
    try {
      const oembedRes = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`, {
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });
      if (oembedRes.ok) {
        const oData = await oembedRes.json();
        result.title = oData.title || result.title;
        result.author = oData.author_name || result.author;
        result.thumbnail = oData.thumbnail_url || result.thumbnail;
        result.ok = true;
        if (result.status === 'UNKNOWN') {
          result.status = 'OK';
          result.playableInEmbed = true;
        }
      } else if (oembedRes.status === 401 || oembedRes.status === 403) {
        if (result.status === 'UNKNOWN' || result.status === 'OK') {
          result.playableInEmbed = false;
          result.reason = result.reason || '이 영상은 유튜브 게시자가 외부 퍼가기(임베드)를 제한했습니다.';
        }
      }
    } catch (_) {}
  }

  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  return res.status(200).json(result);
}
