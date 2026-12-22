import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectReusableGovernance } from './reusable-governance-integrity.mjs';
import { validateVisibleTerms } from './frontend-visible-terms-contract.mjs';
import { validateKrdsMapping } from './krds-profile-mapping-contract.mjs';
import { queryConsumerContractErrors, validateUiQuality } from './ui-quality-scenarios-contract.mjs';
import { discoverPageRoutes, inspectRouteRepository, validateRouteCapabilities } from './ui-route-capabilities-contract.mjs';
import { buildUrlStateCensus, compareUrlStateCensus, validateUrlStateCensus } from './ui-url-state-census.mjs';
import { validateUrlStateApproval } from './ui-url-state-approval-contract.mjs';
import { readAdopterProject, adopterContractChanged } from './reusable-adopter-project.mjs';
import { buildAdopterContractArtifacts, currentContractArtifacts } from './adopter-api-contract.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PATHS = {
  routes: 'config/ui-route-capabilities.json',
  census: 'config/ui-url-state-census.json',
  approval: 'config/ui-url-state-approval.json',
  approvalSchema: 'config/ui-url-state-approval.schema.json',
  quality: 'config/ui-quality-scenarios.json',
  terms: 'config/frontend-visible-terms.json',
  krds: 'config/krds-profile-mapping.json',
  upstreamTerms: 'config/governance/upstream-review/frontend-visible-terms.json',
};

const NOOP_DURABLE_READER = () => ({ verified: false, reasonCode: 'durable-readback-not-executed' });

function hasMeasuredScenario(targetRoot, qualityDocument) {
  const doc = qualityDocument ?? (existsSync(resolve(targetRoot, PATHS.quality))
    ? JSON.parse(readFileSync(resolve(targetRoot, PATHS.quality), 'utf8'))
    : null);
  return Boolean(doc?.scenarios?.some(({ currentBaseline }) => currentBaseline?.status === 'measured'));
}

// 신뢰된 형제 판독기는 모듈 로드 시점의 ROOT 매니페스트를 읽지 않고 호출 시점 repoRoot 로 지연 초기화된다.
// 대상 저장소의 스크립트는 절대 실행하지 않는다(변조된 대상이 verified:true 를 위조하지 못하게 한다).
const trustedEvidenceReader = existsSync(resolve(ROOT, 'scripts/ui-quality-evidence-durability.mjs'))
  ? (await import('./ui-quality-evidence-durability.mjs')).verifyDurableEvidenceFromRepository
  : null;

export function durableEvidenceReaderForRoot(targetRoot, qualityDocument) {
  const resolved = resolve(targetRoot);
  if (!hasMeasuredScenario(resolved, qualityDocument)) return NOOP_DURABLE_READER;
  if (!trustedEvidenceReader) return NOOP_DURABLE_READER;
  return (args = {}) => trustedEvidenceReader({ ...args, repoRoot: args?.repoRoot ?? resolved });
}

export const durableEvidenceReader = (args = {}) => durableEvidenceReaderForRoot(args?.repoRoot ?? ROOT)(args);

export function readReusableUiContracts(root) {
  return Object.fromEntries(Object.entries(PATHS).map(([key, path]) => [key, JSON.parse(readFileSync(resolve(root, path), 'utf8'))]));
}

/** The CLI supplies scopes independently derived by integrity, never by the active manifests themselves. */
export function validateActiveUiContracts(root, reviewScopes, documents = readReusableUiContracts(root),
  { census: actual = buildUrlStateCensus({ repoRoot: root }) } = {}) {
  const errors = [];
  const append = (family, found) => errors.push(...found.map(error => `${family}: ${error}`));
  const repository = inspectRouteRepository(root);
  append('routes', validateRouteCapabilities(documents.routes, repository).errors);
  append('url-census', validateUrlStateCensus(documents.census, { repoRoot: root, approvalOverlay: documents.approval }));
  append('url-census', compareUrlStateCensus(documents.census, actual));
  if (actual.summary.exactPopulations.filesystemRoutes !== discoverPageRoutes(root).length) {
    errors.push('url-census: independent route scanners disagree on the active population');
  }
  append('url-approval', validateUrlStateApproval(documents.approval, documents.census, documents.approvalSchema));
  if (!Array.isArray(reviewScopes?.uiQuality?.scenarioIds) || !Array.isArray(reviewScopes?.visibleTerms?.pilotIds)) {
    return [...errors, 'applicability: independently verified review scopes are missing'];
  }
  const pilots = documents.upstreamTerms.pilotCensus.filter(row => reviewScopes.visibleTerms.pilotIds.includes(row.id));
  if (pilots.length !== reviewScopes.visibleTerms.pilotIds.length || pilots.length === 0) {
    errors.push('applicability: pilot scope is empty, duplicated, or absent from the upstream snapshot');
  }
  append('visible-terms', validateVisibleTerms(documents.terms, { root, expectedPilotRoutes: pilots.map(row => row.route) }));
  append('krds', validateKrdsMapping(documents.krds, { root }));
  // measured 기준선은 저장소에서 다시 읽은 결합 요약으로만 인정한다.
  append('ui-quality', validateUiQuality(documents.quality, documents.routes, root, durableEvidenceReaderForRoot(root, documents.quality),
    { sourceRoot: root, scenarioIds: reviewScopes.uiQuality.scenarioIds }));
  append('ui-quality-query', queryConsumerContractErrors(documents.quality, documents.census));
  return errors;
}

export function verifyReusableGovernance(root = ROOT, { adopter = false, verifyContracts = false } = {}) {
  const report = {
    schemaVersion: 1,
    authority: 'reusable-artifact-technical-contract-results',
    profile: null,
    environmentApproved: false,
    errors: [],
    verifiedContracts: [],
    applicability: null,
  };
  try {
    const inspection = inspectReusableGovernance(resolve(root), { requireLock: true, adopter });
    report.profile = inspection.metadata?.profile ?? null;
    report.errors.push(...inspection.errors.map(error => `projection-integrity: ${error}`));
    report.applicability = inspection.reviewScopes;
    if (report.errors.length) return report;
    report.errors.push(...validateActiveUiContracts(resolve(root), inspection.reviewScopes, undefined, { census: inspection.urlStateCensus }));
    if (adopter && verifyContracts && report.errors.length === 0) {
      const project = readAdopterProject(resolve(root));
      if (adopterContractChanged(project.baseline, project.revision)) {
        const expected = buildAdopterContractArtifacts(resolve(root));
        const actual = currentContractArtifacts(resolve(root));
        const drift = [...new Set([...expected.keys(), ...actual.keys()])].filter(path => expected.get(path) !== actual.get(path));
        if (drift.length) report.errors.push(`Adopter API contract generation drift: ${drift.join(', ')}`);
      }
    }
    if (report.errors.length === 0) {
      report.verifiedContracts = ['projection-integrity', 'routes', 'url-census', 'url-approval', 'visible-terms', 'krds', 'ui-quality', 'ui-quality-query'];
    }
  } catch (error) {
    report.errors.push(`verification could not complete: ${error.message}`);
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const adopter = process.argv.includes('--adopter');
  const args = process.argv.slice(2).filter(arg => arg !== '--adopter');
  if (args.length !== 0 && (args.length !== 2 || args[0] !== '--root' || !args[1])) {
    console.error('Usage: node scripts/verify-reusable-governance.mjs [--root PATH]');
    process.exitCode = 1;
  } else {
    const report = verifyReusableGovernance(args[1] ?? ROOT, { adopter, verifyContracts: true });
    console.log(JSON.stringify(report, null, 2));
    if (report.errors.length) process.exitCode = 1;
  }
}
