// 다른 기기, 데이터 영역, 구글 드라이브. OWNER가 붙은 주소는 접속 링크로 연 화면만 부를 수 있다.
import { OWNER_ONLY } from '../access.mjs';
import { renewToken } from '../config.mjs';
import { driveFolders } from '../data.mjs';
import { HttpError, bad, folder, plainErrors, text } from '../input.mjs';

export default (ctx) => {
  const { config, orchestrator, devices, data, google, tailnet, clients, broadcast, deptOf } = ctx;

  return {
    'GET /api/devices': async (_, __, query, me) => {
      if (query.has('fresh')) await Promise.all([tailnet.refresh(ctx.port), devices.pollAll()]);
      return {
        me: { ...devices.me, owner: me.owner, device: me.device?.id || null }, access: tailnet.info, devices: devices.view(), sources: data.sources(),
        google: { ...google.view(), folders: me.owner ? driveFolders() : [] },
        pending: devices.pending && me.owner ? { kind: devices.pending.kind, until: devices.pending.until } : null,
      };
    },
    'OWNER POST /api/devices/code': (_, body) => ({ ...devices.issue(body.kind), url: tailnet.info.url }),
    'OWNER DELETE /api/devices/code': () => devices.cancel(),
    'OWNER POST /api/devices/connect': (_, body) => plainErrors(async () => ({ id: (await devices.connect({ url: text(body.url, '주소', 300), code: text(body.code, '코드', 40), publicUrl: tailnet.info.url })).id })),
    'OWNER POST /api/devices/:id': ({ id }, body) => plainErrors(() => { devices.rename(id, body.name); broadcast({ type: 'state' }); }),
    'DELETE /api/devices/:id': ({ id }, _, __, me) => plainErrors(() => {
      if (!me.owner && me.device.id !== id) throw new HttpError(403, OWNER_ONLY);
      devices.remove(id);
      for (const res of clients) if (res.deviceId === id) res.end();
    }),
    // 잃어버린 기기가 접속 링크까지 알아냈을 수 있을 때 쓴다. 부른 화면에는 새 쿠키를 준다.
    'OWNER POST /api/token': (_, __, ___, me) => {
      config.token = renewToken(config.stateDir);
      me.renew(config.token);
      for (const res of clients) if (!res.deviceId) res.end();
      return { ok: true };
    },
    'OWNER POST /api/access': (_, body) => plainErrors(() => (body.open === false ? tailnet.close(ctx.port) : tailnet.open(ctx.port))),

    'OWNER POST /api/data/local': (_, body) => plainErrors(() => { const s = data.addLocal(folder(body.path), body.name); broadcast({ type: 'state' }); return { key: s.id }; }),
    'OWNER POST /api/data/drive': (_, body) => plainErrors(() => { const s = data.addDrive(String(body.folder || ''), body.name); broadcast({ type: 'state' }); return { key: s.id }; }),
    'OWNER POST /api/data/:id/share': ({ id }, body) => plainErrors(() => { data.share(id, body.shared === true); broadcast({ type: 'state' }); }),
    'OWNER DELETE /api/data/:id': ({ id }) => plainErrors(() => { data.remove(id); broadcast({ type: 'state' }); }),

    'OWNER POST /api/google/connect': (_, body) => plainErrors(() => ({ url: google.begin(body, `http://127.0.0.1:${ctx.port}/google/callback`) })),
    'OWNER POST /api/google/expect': () => { google.expect(`http://127.0.0.1:${ctx.port}/google/callback`); },
    'OWNER DELETE /api/google/expect': () => google.forget(),
    'OWNER POST /api/google/use': (_, body) => plainErrors(async () => ({ url: await google.use(text(body.name, '파일', 300), `http://127.0.0.1:${ctx.port}/google/callback`) })),
    'OWNER GET /api/google/link': () => google.progress(),
    'OWNER POST /api/google/disconnect': async () => { await google.disconnect(); broadcast({ type: 'state' }); },
    'OWNER GET /api/google/folders': (_, __, query) => plainErrors(() => { const id = query.get('id') || 'root'; if (!/^[\w-]{4,200}$/.test(id)) throw bad('폴더가 올바르지 않습니다.'); return google.folders(id); }),

    'POST /api/depts/:id/data': ({ id }, body) => {
      const dept = deptOf(id);
      const known = new Map([...data.of(dept), ...data.sources()].map((s) => [s.key, s]));
      if (!Array.isArray(body.keys) || body.keys.length > 50 || body.keys.some((k) => !known.has(k))) throw bad('허용 목록에 있는 자료만 고를 수 있습니다.');
      dept.data = [...new Set(body.keys)].map((k) => { const { key, type, name, where } = known.get(k); return { key, type, name, where }; });
      orchestrator.touch(dept);
    },
  };
};
