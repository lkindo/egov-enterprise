// 배포 시점의 DB 상태만으로 최초 적용 시각이나 관측 기간을 추론하지 않는다.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { versionTagsByCommit } from './release-main-history.mjs';

export function deployment(job, run, log) {
  // 수신기는 더 새 커밋이 이미 배포된 경우에도 성공으로 종료한다.
  const markers = [...log.matchAll(/배포 완료\(deploy\): revision ([0-9a-f]{40})[ \t]*\r?$/gm)];
  if (run.path !== '.github/workflows/release.yml' || run.event !== 'workflow_run' || run.head_branch !== 'main'
      || job.name !== 'deploy' || job.conclusion !== 'success' || markers.length !== 1
      || markers[0][1] !== job.head_sha || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(job.completed_at)
      || !Number.isFinite(Date.parse(job.completed_at))
      || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+\/job\/\d+$/.test(job.html_url)) {
    throw new Error('수신기의 배포 완료 커밋과 성공한 main 배포 잡을 대조할 수 없습니다.');
  }
  const reports = log.split(/\r?\n/).filter(line => line.includes('Flyway (public) '));
  const report = reports.length === 1 && log.indexOf(reports[0]) < markers[0].index
    ? reports[0].match(/(?:^|[ \t])Flyway \(public\) ([0-9a-f]{40}) (latest=\d+(?:\.\d+)* installed_on=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d failed=\d+ unvalidated_checks=\d+)$/)
    : null;
  const database = report?.[1] === job.head_sha ? report[2] : undefined;
  return { sha: job.head_sha, time: job.completed_at, url: job.html_url, database };
}

export function draft(before, after, files, tags) {
  if (before.time >= after.time || before.sha === after.sha) throw new Error('서로 다른 배포를 시간순으로 지정하세요.');
  if (!files.length || files.some(name => !/^V\d+(?:[._]\d+)*__[\w.-]+\.sql$/.test(name))) {
    throw new Error('추가된 버전 마이그레이션 목록을 확인하세요.');
  }
  const list = files.join(', ');
  const evidence = '[배포 잡](' + after.url + ')';
  const lines = ['검토용 초안 — 두 배포의 연속 여부는 검사하지 않습니다. 중간 배포가 없는지, DB 최초 적용과 관측 완료 여부를 별도로 확인하세요.', before.sha + ' → ' + after.sha, after.time + ' ' + after.url];
  lines.push('Flyway (public) ' + (after.database ?? '미확인'));
  const versions = tags.filter(tag => /^v\d+\.\d+\.\d+$/.test(tag));
  const latest = files.map(name => name.split('__')[0].slice(1).replaceAll('_', '.'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  if (versions.length !== 1) {
    lines.push('배포 커밋의 릴리스 태그가 없거나 여러 개여서 표 행을 보류합니다. 후보 파일: ' + list);
  } else if (!after.database?.startsWith('latest=' + latest + ' ') ||
      !after.database.endsWith(' failed=0 unvalidated_checks=0')) {
    lines.push('최신 버전 일치·실패 0건·미검증 CHECK 0건을 확인하지 못해 표 행을 보류합니다. 후보 파일: ' + list);
  } else {
    lines.push(['', versions[0], after.time.slice(0, 10), 'production', list, evidence, ''].join(' | ').trim());
  }
  return lines.join('\n');
}

function read(program, ...args) {
  // 원문 로그·오류 본문은 출력하지 않는다.
  return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
}

function readJob(id) {
  const api = path => JSON.parse(read('gh', 'api', 'repos/{owner}/{repo}/actions/' + path));
  const job = api('jobs/' + id);
  return deployment(job, api('runs/' + job.run_id), read('gh', 'run', 'view', '--job', id, '--log'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  function main(ids) {
    if (![1, 2].includes(ids.length) || !ids.every(id => /^\d+$/.test(id))) {
      throw new Error('사용법: node scripts/migration-release-draft.mjs [직전 배포 job ID] <대상 배포 job ID>');
    }
    if (ids.length === 1) {
      const { sha, time, url, database } = readJob(ids[0]);
      console.log(time, sha, url);
      if (!database) throw new Error('Flyway (public) 미확인');
      console.log('Flyway (public)', database);
      return;
    }
    const [before, after] = ids.map(readJob);
    read('git', 'merge-base', '--is-ancestor', before.sha, after.sha);
    const dir = 'api-server/src/main/resources/db/migration';
    const names = read('git', 'diff', '--name-only', '-z', '--diff-filter=A', '--relative=' + dir, before.sha, after.sha,
      '--', dir + '/V*.sql').split('\0').filter(Boolean);
    console.log(draft(before, after, names, versionTagsByCommit().get(after.sha) ?? []));
  }
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.code || 'status' in error ? 'Git 이력과 배포 잡·로그 열람 가능 여부를 확인하세요.' : error.message);
    process.exitCode = 1;
  }
}
