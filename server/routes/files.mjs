// 폴더 찾기, 파일 탐색기, 스킬 목록
import fs from 'node:fs';
import path from 'node:path';
import * as folders from '../folders.mjs';
import { absolute, bad, insideOf } from '../input.mjs';
import { skillUse } from '../skills.mjs';

export default (ctx) => {
  const { store, companyOf, deptOf, rootsOf, skillsFor } = ctx;

  return {
    'GET /api/folders': (_, __, query) => folders.browse(query.get('path') ? absolute(query.get('path')) : '', { hidden: query.has('hidden') }),
    'GET /api/folders/search': (_, __, query) => folders.search(String(query.get('q') || '').slice(0, 200), query.get('root') ? absolute(query.get('root')) : ''),
    'GET /api/folders/places': () => folders.places([
      ...store.companies.map((c) => ({ label: c.name, path: c.cwd })),
      ...[...store.depts.values()].filter((d) => d.cwd).map((d) => ({ label: d.name, path: d.cwd })),
    ]),
    'POST /api/folders': async (_, body) => {
      try { return { path: await folders.create(absolute(body.parent), body.name) }; } catch (error) { throw bad(error.message); }
    },

    'GET /api/skills': (_, __, query) => {
      const dept = query.get('dept') ? deptOf(query.get('dept')) : null;
      const use = dept ? skillUse(dept) : {};
      const folders = dept ? rootsOf(dept) : [query.get('cwd') ? absolute(query.get('cwd')) : companyOf(query.get('company')).cwd, ...query.getAll('also').map(absolute)];
      const all = new Map(folders.flatMap((cwd) => skillsFor(cwd)).reverse().map((s) => [s.key, s])); // 이름이 같으면 부서 폴더의 것을 보여 준다
      return [...all.values()].sort((a, b) => a.name.localeCompare(b.name)).map(({ key, name, description, sourceLabel, defaultOn }) => ({ key, name, description, sourceLabel, defaultOn, used: use[key] }));
    },

    'GET /api/depts/:id/files': ({ id }, _, query) => {
      const { file: dir } = insideOf(rootsOf(deptOf(id)), query.get('path'));
      if (!fs.statSync(dir).isDirectory()) throw bad('폴더가 아닙니다.');
      const items = fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.name !== '.git' && d.name !== '.DS_Store' && (query.has('hidden') || !d.name.startsWith('.')))
        .map((d) => {
          let folder = d.isDirectory();
          if (d.isSymbolicLink()) try { folder = fs.statSync(path.join(dir, d.name)).isDirectory(); } catch {}
          return { name: d.name.normalize('NFC'), path: path.join(query.get('path') || '', d.name), folder };
        })
        .sort((a, b) => b.folder - a.folder || folders.byName(a, b));
      return { entries: items.slice(0, 1000), cut: items.length > 1000 };
    },

    'GET /api/depts/:id/file': ({ id }, _, query) => {
      const { file } = insideOf(rootsOf(deptOf(id)), query.get('path'));
      const stat = fs.statSync(file);
      if (!stat.isFile()) throw bad('파일이 아닙니다.');
      const bytes = Buffer.alloc(Math.min(stat.size, 400_000));
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, bytes, 0, bytes.length, 0); } finally { fs.closeSync(fd); }
      if (bytes.includes(0)) return { path: query.get('path'), binary: true, size: stat.size };
      return { path: query.get('path'), text: bytes.toString('utf8'), cut: stat.size > bytes.length, size: stat.size };
    },
  };
};
