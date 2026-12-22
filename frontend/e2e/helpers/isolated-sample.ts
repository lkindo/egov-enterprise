import { execFileSync } from 'node:child_process';
import { assertCiProject, assertIsolatedTarget, assertOwnedDatabase } from '../../../scripts/e2e-isolation.mjs';
import { expect } from '../fixtures/browser-test';

const institutionRows = `
  SELECT inst_cd || ':' || proc_se FROM tb_inst_cd_rcptn_log
  WHERE inst_cd IN ('E2E0044','E2E0045','E2E0046') ORDER BY inst_cd;`;
const jobRows = `
  SELECT job_sn || ':' || prcs_stts_nm || ':' || rtry_nmtm FROM tb_sys_job
  WHERE job_mng_no IN ('00000000-0000-4000-8000-000000000041','00000000-0000-4000-8000-000000000042')
  ORDER BY job_mng_no;`;

// 새 기관 원장과 한도를 소진한 작업은 화면에서 만들 수 없다.
// 격리 실행기 소유의 일회용 PostgreSQL에만 고정된 표본을 추가하고 이미 있는 행은 변경하지 않는다.
export async function isolatedSample(action: 'seed-institutions' | 'institutions' | 'seed-jobs' | 'jobs' | 'audit-count') {
  const runtime = await assertIsolatedTarget();
  const { runId, databaseId } = runtime;
  if (!/^[0-9a-f]{24}$/.test(runId) || !/^[0-9a-f]{64}$/.test(databaseId)) throw Error('격리 실행 식별자가 없습니다.');
  const docker = (args: string[], input = '') => {
    try {
      return execFileSync('docker', args, {
        encoding: 'utf8',
        timeout: 12000,
        windowsHide: true,
        stdio: 'pipe',
        input,
      }).trim();
    } catch {
      throw Error('일회용 표본 준비 또는 확인 실패: ' + action);
    }
  };
  const [box] = JSON.parse(docker(['inspect', databaseId]));
  if (box.Id !== databaseId || !box.State.Running) throw Error('격리 실행기의 DB가 아닙니다.');
  const labels = box.Config.Labels ?? {};
  if (labels['com.docker.compose.project']) {
    // assertIsolatedTarget의 제어 채널은 매번 assertOwnedComposeRuntime으로 DB·API·볼륨·망을 대조한다.
    // 일회용 볼륨을 쓰는 CI는 현재 실행과 재시도 번호에 속한 db 서비스만 허용한다.
    const project = assertCiProject({ ...process.env, COMPOSE_PROJECT_NAME: labels['com.docker.compose.project'] });
    const [mount] = box.Mounts;
    if (labels['com.docker.compose.service'] !== 'db' || box.Mounts.length !== 1 ||
        mount.Type !== 'volume' || mount.Name !== project + '-database' ||
        mount.Destination !== '/var/lib/postgresql/data') throw Error('CI 전용 DB 볼륨이 아닙니다.');
  } else {
    assertOwnedDatabase(box, runtime);
    if (box.Name !== '/egov-e2e-' + runId || box.HostConfig.AutoRemove !== true) throw Error('일회용 DB가 아닙니다.');
  }
  const query = (sql: string) =>
    docker(['exec', '-i', databaseId, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'egov', '-d', 'authz_e2e'], sql);
  expect(
    query("SELECT current_database() || ':' || current_user || ':' || current_setting('server_version_num')::integer/10000;"),
  ).toBe('authz_e2e:egov:17');
  switch (action) {
    case 'institutions':
      return query(institutionRows);
    case 'jobs':
      return query(jobRows);
    case 'audit-count':
      return query("SELECT count(*) FROM tb_sys_adt_log WHERE job_nm = 'DURABLE_WORK_RETRY';");
    case 'seed-institutions':
      expect(
        query(
          "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('tb_inst_cd','tb_inst_cd_rcptn_log');",
        ),
      ).toBe('2');
      expect(query('SELECT (SELECT count(*) FROM tb_inst_cd) + (SELECT count(*) FROM tb_inst_cd_rcptn_log);')).toBe('0');
      query(`
        BEGIN;
        INSERT INTO tb_inst_cd(inst_cd,all_inst_nm,lwst_inst_nm,abl_yn) VALUES
          ('E2E0044','점검원장44','시험44','0'),('E2E0045','점검원장45','시험45','0'),('E2E0046','점검원장46','시험46','0');
        INSERT INTO tb_inst_cd_rcptn_log(inst_cd,all_inst_nm,ocrn_ymd,job_sn,proc_se,chg_se_cd) VALUES
          ('E2E0044','점검수신44','20261220',44,'0','2'),
          ('E2E0045','점검수신45','20261220',45,'0','2'),
          ('E2E0046','점검수신46','20261220',46,'0','2');
        COMMIT;`);
      return query(institutionRows);
    case 'seed-jobs':
      expect(
        query(
          "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('tb_sys_job','tb_sys_adt_log');",
        ),
      ).toBe('2');
      expect(query(jobRows)).toBe('');
      // 존재하지 않는 합성 알림을 가리켜 재처리 시 외부 전송이 발생하지 않는다.
      query(`
        INSERT INTO tb_sys_job(job_mng_no,job_se_nm,job_cn,prcs_stts_nm,rtry_nmtm,job_prnmnt_dt,job_cmptn_dt)
        SELECT '00000000-0000-4000-8000-0000000000'||n,'NOTIFICATION_DELIVERY',
          json_build_object('notificationId',90000000+n,'receiver','E2E_MISSING_'||n,'fingerprint',repeat('0',64))::text,
          'FAILED',8,current_timestamp,current_timestamp FROM generate_series(41,42) n;`);
      return query(jobRows);
  }
}
