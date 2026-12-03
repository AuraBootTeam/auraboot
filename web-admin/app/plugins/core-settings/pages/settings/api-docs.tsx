import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import OpenPlatformOperationsWorkspace, { OpenPlatformOperationsTabs } from './OpenPlatformOperationsWorkspace';
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  CheckIcon,
  ChevronDownIcon,
  ClipboardDocumentIcon,
  CodeBracketSquareIcon,
  KeyIcon,
  PlusIcon,
  TrashIcon,
  UserGroupIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { useI18n } from '~/contexts/I18nContext';
import { useToastContext } from '~/contexts/ToastContext';
import OpenPlatformOperationsPanel from './OpenPlatformOperationsPanel';
import { OpenApiInstallationGrantEditor } from '~/ui/smart/admin/OpenApiInstallationGrantEditor';
import { IntegrationTokenPanel } from '~/ui/smart/admin/IntegrationTokenPanel';
import { OpenApiInstallationNotificationEditor } from '~/ui/smart/admin/OpenApiInstallationNotificationEditor';
import { openPlatformApiFetch as apiFetch } from './open-platform-api';
import { MemberPicker } from '~/ui/smart/picker/MemberPicker';

interface Capability {
  code: string;
  method: string;
  pathPattern: string;
  requiredScope: string;
  dataPolicy: string;
  schemaVersion: number;
}

interface Installation {
  pid: string;
  environment: 'development' | 'staging' | 'production';
  status: string;
  scopes: string[];
  rateLimitPerMinute: number;
  installedAt: string;
}

interface ExternalApplication {
  pid: string;
  name: string;
  description?: string;
  status: string;
  createdAt: string;
  accessRole: 'owner' | 'maintainer' | 'viewer';
  permissions: ApplicationPermissions;
  members: ApplicationMember[];
  installations: Installation[];
}

interface ApplicationPermissions {
  manageMembers: boolean;
  disableApplication: boolean;
  manageRuntime: boolean;
  readOperations: boolean;
}

interface ApplicationMember {
  userPid: string;
  displayName: string;
  email?: string;
  role: 'owner' | 'maintainer' | 'viewer';
  createdAt: string;
}

interface OpenPlatformAccess {
  platformAdmin: boolean;
  canCreateApplications: boolean;
  canManageModelNotifications: boolean;
}

interface Credential {
  pid: string;
  clientId: string;
  status: string;
  createdAt: string;
  expiresAt?: string;
  lastUsedAt?: string;
}

interface CredentialSecret {
  credentialPid: string;
  clientId: string;
  clientSecret: string;
  createdAt: string;
  expiresAt?: string;
}

export default function OpenPlatformPage() {
  const { t, locale } = useI18n();
  const [viewParams] = useSearchParams();
  const { showToast } = useToastContext();
  const [applications, setApplications] = useState<ExternalApplication[]>([]);
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [access, setAccess] = useState<OpenPlatformAccess>({
    platformAdmin: false,
    canCreateApplications: false,
    canManageModelNotifications: false,
  });
  const [credentials, setCredentials] = useState<Record<string, Credential[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [appName, setAppName] = useState('');
  const [appDescription, setAppDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [installingApp, setInstallingApp] = useState<string | null>(null);
  const [environment, setEnvironment] = useState<Installation['environment']>('development');
  const [rateLimitPerMinute, setRateLimitPerMinute] = useState(600);
  const [selectedScopes, setSelectedScopes] = useState<Set<string>>(new Set());
  const [secret, setSecret] = useState<CredentialSecret | null>(null);
  const [operationsInstallation, setOperationsInstallation] = useState<string | null>(null);
  const [grantInstallation, setGrantInstallation] = useState<string | null>(null);
  const [tokenInstallation, setTokenInstallation] = useState<string | null>(null);
  const grantTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!grantInstallation && grantTrigger.current?.isConnected && !grantTrigger.current.matches(':disabled')) {
      grantTrigger.current.focus();
      grantTrigger.current = null;
    }
  }, [grantInstallation]);
  const [notificationInstallation, setNotificationInstallation] = useState<string | null>(null);
  const [pendingRotate, setPendingRotate] = useState<{
    installationPid: string;
    credential: Credential;
  } | null>(null);
  const [rotationGraceMinutes, setRotationGraceMinutes] = useState(1440);
  const rotationGraceInvalid =
    !Number.isInteger(rotationGraceMinutes) ||
    rotationGraceMinutes < 5 ||
    rotationGraceMinutes > 10080;
  const [pendingRevoke, setPendingRevoke] = useState<{
    installationPid: string;
    credential: Credential;
  } | null>(null);
  const [editingScopes, setEditingScopes] = useState<Installation | null>(null);
  const [pendingDisable, setPendingDisable] = useState<
    | { kind: 'application'; pid: string; name: string }
    | { kind: 'installation'; pid: string; name: string }
    | null
  >(null);
  const [managingMembers, setManagingMembers] = useState<ExternalApplication | null>(null);
  const [memberPid, setMemberPid] = useState<string | undefined>();
  const [memberRole, setMemberRole] = useState<ApplicationMember['role']>('viewer');

  const scopeCatalog = useMemo(
    () => [...new Set(capabilities.map((capability) => capability.requiredScope))].sort(),
    [capabilities],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [appData, capabilityData, accessData] = await Promise.all([
        apiFetch<ExternalApplication[]>('/api/open-platform/applications'),
        apiFetch<Capability[]>('/api/open-platform/capabilities'),
        apiFetch<OpenPlatformAccess>('/api/open-platform/access'),
      ]);
      setApplications(appData ?? []);
      setCapabilities(capabilityData ?? []);
      setAccess(accessData);
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : t('openPlatform.loadFailed', undefined, 'Unable to load Open Platform'),
      );
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const createApplication = async () => {
    if (!appName.trim()) return;
    setCreating(true);
    try {
      await apiFetch<ExternalApplication>('/api/open-platform/applications', {
        method: 'POST',
        body: JSON.stringify({ name: appName.trim(), description: appDescription.trim() || null }),
      });
      setShowCreate(false);
      setAppName('');
      setAppDescription('');
      showToast(t('openPlatform.applicationCreated', undefined, 'Application created'), 'success');
      await load();
    } catch (createError) {
      showToast(
        createError instanceof Error
          ? createError.message
          : t('openPlatform.createFailed', undefined, 'Unable to create application'),
        'error',
      );
    } finally {
      setCreating(false);
    }
  };

  const beginInstall = (applicationPid: string) => {
    setInstallingApp(applicationPid);
    setEnvironment('development');
    setRateLimitPerMinute(600);
    setSelectedScopes(new Set(scopeCatalog.slice(0, 1)));
  };

  const install = async () => {
    if (!installingApp || selectedScopes.size === 0) return;
    try {
      await apiFetch<Installation>(
        `/api/open-platform/applications/${installingApp}/installations`,
        {
          method: 'POST',
          body: JSON.stringify({ environment, scopes: [...selectedScopes], rateLimitPerMinute }),
        },
      );
      setInstallingApp(null);
      showToast(t('openPlatform.installed', undefined, 'Application installed'), 'success');
      await load();
    } catch (installError) {
      showToast(
        installError instanceof Error
          ? installError.message
          : t('openPlatform.installFailed', undefined, 'Unable to install application'),
        'error',
      );
    }
  };

  const loadCredentials = async (installationPid: string) => {
    try {
      const result = await apiFetch<Credential[]>(
        `/api/open-platform/installations/${installationPid}/credentials`,
      );
      setCredentials((current) => ({ ...current, [installationPid]: result ?? [] }));
    } catch (credentialError) {
      showToast(
        credentialError instanceof Error
          ? credentialError.message
          : t('openPlatform.credentialsFailed', undefined, 'Unable to load credentials'),
        'error',
      );
    }
  };

  const createCredential = async (installationPid: string) => {
    try {
      const created = await apiFetch<CredentialSecret>(
        `/api/open-platform/installations/${installationPid}/credentials`,
        { method: 'POST' },
      );
      setSecret(created);
      await loadCredentials(installationPid);
    } catch (credentialError) {
      showToast(
        credentialError instanceof Error
          ? credentialError.message
          : t('openPlatform.credentialCreateFailed', undefined, 'Unable to create credential'),
        'error',
      );
    }
  };

  const revokeCredential = async () => {
    if (!pendingRevoke) return;
    const { installationPid, credential } = pendingRevoke;
    try {
      await apiFetch<void>(
        `/api/open-platform/installations/${installationPid}/credentials/${credential.pid}`,
        { method: 'DELETE' },
      );
      setPendingRevoke(null);
      showToast(t('openPlatform.credentialRevoked', undefined, 'Credential revoked'), 'success');
      await loadCredentials(installationPid);
    } catch (revokeError) {
      showToast(
        revokeError instanceof Error
          ? revokeError.message
          : t('openPlatform.revokeFailed', undefined, 'Unable to revoke credential'),
        'error',
      );
    }
  };

  const rotateCredential = async () => {
    if (!pendingRotate) return;
    try {
      const rotated = await apiFetch<{ credential: CredentialSecret }>(
        `/api/open-platform/installations/${pendingRotate.installationPid}/credentials/${pendingRotate.credential.pid}/rotate`,
        { method: 'POST', body: JSON.stringify({ graceMinutes: rotationGraceMinutes }) },
      );
      setSecret(rotated.credential);
      await loadCredentials(pendingRotate.installationPid);
      setPendingRotate(null);
      showToast(
        t(
          'openPlatform.credentialRotated',
          undefined,
          'Credential rotated; the previous secret remains valid during the grace period',
        ),
        'success',
      );
    } catch (rotateError) {
      showToast(
        rotateError instanceof Error
          ? rotateError.message
          : t('openPlatform.rotateFailed', undefined, 'Unable to rotate credential'),
        'error',
      );
    }
  };

  const beginEditScopes = (installation: Installation) => {
    setSelectedScopes(new Set(installation.scopes));
    setEditingScopes(installation);
  };

  const updateScopes = async () => {
    if (!editingScopes || selectedScopes.size === 0) return;
    try {
      await apiFetch<Installation>(`/api/open-platform/installations/${editingScopes.pid}/scopes`, {
        method: 'PUT',
        body: JSON.stringify({ scopes: [...selectedScopes] }),
      });
      setEditingScopes(null);
      showToast(
        t('openPlatform.scopesUpdated', undefined, 'Scopes updated; existing tokens were revoked'),
        'success',
      );
      await load();
    } catch (scopeError) {
      showToast(
        scopeError instanceof Error
          ? scopeError.message
          : t('openPlatform.scopeUpdateFailed', undefined, 'Unable to update scopes'),
        'error',
      );
    }
  };

  const disableTarget = async () => {
    if (!pendingDisable) return;
    const path =
      pendingDisable.kind === 'application'
        ? `/api/open-platform/applications/${pendingDisable.pid}`
        : `/api/open-platform/installations/${pendingDisable.pid}`;
    try {
      await apiFetch<void>(path, { method: 'DELETE' });
      setPendingDisable(null);
      showToast(
        t('openPlatform.disabled', undefined, 'Access disabled and active tokens revoked'),
        'success',
      );
      await load();
    } catch (disableError) {
      showToast(
        disableError instanceof Error
          ? disableError.message
          : t('openPlatform.disableFailed', undefined, 'Unable to disable access'),
        'error',
      );
    }
  };

  const copy = async (value: string) => {
    await navigator.clipboard.writeText(value);
    showToast(t('common.copied', undefined, 'Copied to clipboard'), 'success');
  };

  const saveMember = async () => {
    if (!managingMembers || !memberPid) return;
    try {
      await apiFetch<ApplicationMember>(
        `/api/open-platform/applications/${managingMembers.pid}/members/${memberPid}`,
        { method: 'PUT', body: JSON.stringify({ role: memberRole }) },
      );
      setMemberPid(undefined);
      setMemberRole('viewer');
      showToast(t('openPlatform.memberSaved', undefined, 'Application member saved'), 'success');
      await load();
      setManagingMembers(null);
    } catch (memberError) {
      showToast(
        memberError instanceof Error
          ? memberError.message
          : t('openPlatform.memberSaveFailed', undefined, 'Unable to save application member'),
        'error',
      );
    }
  };

  const removeMember = async (application: ExternalApplication, member: ApplicationMember) => {
    try {
      await apiFetch<void>(
        `/api/open-platform/applications/${application.pid}/members/${member.userPid}`,
        { method: 'DELETE' },
      );
      showToast(
        t('openPlatform.memberRemoved', undefined, 'Application member removed'),
        'success',
      );
      await load();
      setManagingMembers(null);
    } catch (memberError) {
      showToast(
        memberError instanceof Error
          ? memberError.message
          : t('openPlatform.memberRemoveFailed', undefined, 'Unable to remove application member'),
        'error',
      );
    }
  };

  const operationsView = viewParams.get('view');
  if (operationsView === 'calls' || operationsView === 'webhooks') {
    return <OpenPlatformOperationsWorkspace view={operationsView} applications={applications} loading={loading && applications.length === 0} error={error} onRetry={() => void load()} />;
  }

  return (
    <main
      className="mx-auto w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] min-w-0 space-y-6 p-4 sm:w-auto sm:max-w-6xl sm:p-6"
      data-testid="open-platform-page"
    >
      <OpenPlatformOperationsTabs view="applications" />
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-gray-950 dark:text-white">
            {t('openPlatform.title', undefined, 'Open Platform')}
          </h1>
          <p data-testid="open-platform-intro" className="mt-1 max-w-full text-sm break-normal break-words whitespace-normal text-gray-500 sm:max-w-2xl dark:text-gray-400">
            {t('openPlatform.applicationsIntro', undefined, locale.startsWith('zh')
              ? '管理应用、环境及接口访问权限。'
              : 'Manage applications, environments, and API access.')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 [&>a]:shrink-0 [&>a]:whitespace-nowrap [&>button]:shrink-0 [&>button]:whitespace-nowrap">
          {access.canCreateApplications && (
            <Link
              to="/p/c/open_platform_publications"
              data-testid="open-platform-publications-link"
              className="rounded-control border-border-strong bg-panel text-text inline-flex items-center gap-2 border px-3 py-2 text-sm"
            >
              {t(
                'openPlatform.publications.title',
                undefined,
                locale.startsWith('zh') ? '公共资源发布' : 'Public resource publications',
              )}
            </Link>
          )}
          {access.platformAdmin && <Link to="/p/c/open_platform_actions" data-testid="open-platform-actions-link"
            className="rounded-control border-border-strong bg-panel text-text inline-flex items-center gap-2 border px-3 py-2 text-sm">
            {t('openPlatform.actions.title', undefined, locale.startsWith('zh') ? '公共业务接口' : 'Public business APIs')}
          </Link>}
          <details className="group relative">
            <summary data-testid="open-platform-docs-menu" className="rounded-control border-border-strong bg-panel text-text inline-flex items-center gap-2 border px-3 py-2 text-sm cursor-pointer list-none">
              {t('openPlatform.integrationDocs', undefined, locale.startsWith('zh') ? '接入文档' : 'Integration docs')}
              <ChevronDownIcon className="h-3.5 w-3.5 group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="rounded-control border-border bg-panel z-10 mt-2 grid w-max max-w-[calc(100vw-3rem)] gap-1 border p-2 shadow-md sm:absolute sm:end-0">
              <a
                href={locale.startsWith('zh') ? '/docs/open-platform-integration.zh-CN.html' : '/docs/open-platform-integration.html'}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="open-platform-integration-guide"
                className="rounded-control border-border-strong bg-panel text-text inline-flex items-center gap-2 border px-3 py-2 text-sm"
              >
                <ClipboardDocumentIcon className="h-4 w-4" />
                {t('openPlatform.integrationGuide', undefined, locale.startsWith('zh') ? '接入指南（中文）' : 'Integration guide (English)')}
                <ArrowTopRightOnSquareIcon className="h-4 w-4" />
              </a>
              <a
                href={locale.startsWith('zh') ? '/docs/open-platform-integration.html' : '/docs/open-platform-integration.zh-CN.html'}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="open-platform-integration-guide-alternate"
                className="rounded-control border-border-strong bg-panel text-text inline-flex items-center gap-2 border px-3 py-2 text-sm"
              >
                {t('openPlatform.integrationGuideAlternate', undefined, locale.startsWith('zh') ? 'English guide' : '接入指南（中文）')}
                <ArrowTopRightOnSquareIcon className="h-4 w-4" />
              </a>
              <button
                type="button"
                onClick={() =>
                  window.open(
                    '/swagger-ui/index.html?urls.primaryName=open-platform',
                    '_blank',
                    'noopener,noreferrer',
                  )
                }
                className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
              >
                <CodeBracketSquareIcon className="h-4 w-4" />
                {t('openPlatform.apiReference', undefined, 'API reference')}
                <ArrowTopRightOnSquareIcon className="h-4 w-4" />
              </button>
            </div>
          </details>
          {access.canCreateApplications && (
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
              data-testid="open-platform-create-app"
            >
              <PlusIcon className="h-4 w-4" />
              {t('openPlatform.newApplication', undefined, 'New application')}
            </button>
          )}
        </div>
      </header>

      {loading && applications.length === 0 ? (
        <div className="rounded-xl border border-gray-200 bg-white py-16 text-center text-sm text-gray-500 dark:border-gray-800 dark:bg-gray-900">
          {t('common.loading', undefined, 'Loading…')}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 inline-flex items-center gap-2 font-medium"
          >
            <ArrowPathIcon className="h-4 w-4" />
            {t('common.retry', undefined, 'Retry')}
          </button>
        </div>
      ) : applications.length === 0 ? (
        <div
          className="rounded-xl border border-dashed border-gray-300 bg-white px-6 py-16 text-center dark:border-gray-700 dark:bg-gray-900"
          data-testid="open-platform-empty"
        >
          <KeyIcon className="mx-auto h-10 w-10 text-gray-300" />
          <h2 className="mt-3 font-medium text-gray-900 dark:text-white">
            {t('openPlatform.emptyTitle', undefined, 'No external applications yet')}
          </h2>
          <p className="mt-1 text-sm text-gray-500">
            {t(
              access.canCreateApplications
                ? 'openPlatform.emptyBody'
                : 'openPlatform.emptyCollaboratorBody',
              undefined,
              access.canCreateApplications
                ? 'Create the first application to issue tenant-bound credentials.'
                : 'No Open Platform applications have been shared with you.',
            )}
          </p>
        </div>
      ) : (
        <div className="space-y-4" data-testid="open-platform-application-list">
          {applications.map((application) => (
            <article
              key={application.pid}
              className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-gray-800 dark:bg-gray-900"
            >
              <div className="flex flex-col gap-3 border-b border-gray-100 p-5 sm:flex-row sm:items-center sm:justify-between dark:border-gray-800">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="min-w-0 font-semibold break-words text-gray-950 dark:text-white">
                      {application.name}
                    </h2>
                    <StatusBadge status={application.status} t={t} />
                    <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                      {t(
                        `openPlatform.role.${application.accessRole}`,
                        undefined,
                        application.accessRole,
                      )}
                    </span>
                  </div>
                  {application.description && (
                    <p className="mt-1 text-sm text-gray-500">{application.description}</p>
                  )}
                </div>
                <div className="flex gap-2">
                  {application.permissions.manageMembers && (
                    <button
                      type="button"
                      onClick={() => setManagingMembers(application)}
                      className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200"
                    >
                      <UserGroupIcon className="h-4 w-4" />
                      {t('openPlatform.manageMembers', undefined, 'Manage members')}
                    </button>
                  )}
                  {application.permissions.manageRuntime && (
                    <button
                      type="button"
                      onClick={() => beginInstall(application.pid)}
                      disabled={application.status !== 'active'}
                      className="inline-flex items-center gap-2 self-start rounded-lg border border-indigo-200 px-3 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-40 dark:border-indigo-800 dark:text-indigo-300"
                      data-testid={`open-platform-install-${application.pid}`}
                    >
                      <PlusIcon className="h-4 w-4" />
                      {t('openPlatform.addInstallation', undefined, 'Add installation')}
                    </button>
                  )}
                  {application.status === 'active' &&
                    application.permissions.disableApplication && (
                      <button
                        type="button"
                        onClick={() =>
                          setPendingDisable({
                            kind: 'application',
                            pid: application.pid,
                            name: application.name,
                          })
                        }
                        className="rounded-lg border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300"
                      >
                        {t('openPlatform.disable', undefined, 'Disable')}
                      </button>
                    )}
                </div>
              </div>
              <div className="space-y-3 p-5">
                <div
                  className="flex flex-wrap gap-2"
                  aria-label={t('openPlatform.members', undefined, 'Members')}
                >
                  {application.members.map((member) => (
                    <span
                      key={member.userPid}
                      className="rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-700 dark:bg-gray-800 dark:text-gray-200"
                    >
                      {member.displayName} ·{' '}
                      {t(`openPlatform.role.${member.role}`, undefined, member.role)}
                    </span>
                  ))}
                </div>
                {application.installations.length === 0 ? (
                  <p className="text-sm text-gray-400">
                    {t('openPlatform.noInstallations', undefined, 'No installations')}
                  </p>
                ) : (
                  application.installations.map((installation) => (
                    <div
                      key={installation.pid}
                      className="min-w-0 rounded-lg border border-gray-200 p-4 dark:border-gray-700"
                      data-testid={`open-platform-installation-${installation.pid}`}
                    >
                      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-gray-900 dark:text-white">
                              {t(
                                `openPlatform.environment.${installation.environment}`,
                                undefined,
                                installation.environment,
                              )}
                            </span>
                            <StatusBadge status={installation.status} t={t} />
                          </div>
                        </div>
                        <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 sm:flex sm:w-auto sm:flex-wrap sm:justify-end">
                          {application.permissions.readOperations && (
                            <Link
                              to={`/settings/api-docs?${new URLSearchParams({
                                view: 'calls', application: application.pid, installation: installation.pid,
                              })}`}
                              className="rounded-control border-border-strong text-accent inline-flex items-center justify-center border px-2.5 py-1.5 text-xs font-medium"
                            >
                              {t('openPlatform.callLogs', undefined, locale.startsWith('zh') ? '接口调用日志' : 'API call logs')}
                            </Link>
                          )}
                          {application.permissions.readOperations && (
                            <Link
                              to={`/settings/api-docs?${new URLSearchParams({
                                view: 'webhooks', application: application.pid, installation: installation.pid,
                              })}`}
                              className="rounded-control border-border-strong text-text-2 inline-flex items-center justify-center border px-2.5 py-1.5 text-xs font-medium"
                            >
                              {t('openPlatform.webhookDeliveries', undefined, locale.startsWith('zh') ? 'Webhook 投递' : 'Webhook deliveries')}
                            </Link>
                          )}
                          {application.permissions.readOperations && (
                            <button
                              type="button"
                              onClick={() =>
                                setOperationsInstallation((current) => current === installation.pid ? null : installation.pid)
                              }
                              className="inline-flex min-w-0 items-center justify-center gap-1 rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200"
                              data-testid={`open-platform-operations-${installation.pid}`}
                              aria-expanded={operationsInstallation === installation.pid}
                            >
                              <WrenchScrewdriverIcon className="h-3.5 w-3.5" />
                              {t('openPlatform.operations', undefined, 'Operations')}
                            </button>
                          )}
                          {access.platformAdmin && application.permissions.manageRuntime && (
                            <button
                              type="button"
                              onClick={event => { grantTrigger.current = event.currentTarget; setGrantInstallation(installation.pid); }}
                              disabled={grantInstallation !== null}
                              aria-expanded={grantInstallation === installation.pid}
                              className="min-w-0 rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40 dark:border-gray-700 dark:text-gray-200"
                            >
                              {t(
                                'openPlatform.installationGrants.open',
                                undefined,
                                locale.startsWith('zh') ? '数据授权' : 'Data authority',
                              )}
                            </button>
                          )}
                          {access.canManageModelNotifications && application.permissions.manageRuntime && (
                            <button
                              type="button"
                              onClick={() => setNotificationInstallation(installation.pid)}
                              disabled={notificationInstallation !== null}
                              aria-expanded={notificationInstallation === installation.pid}
                              className="min-w-0 rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40 dark:border-gray-700 dark:text-gray-200"
                            >
                              {t('openPlatform.notifications.open', undefined, locale.startsWith('zh') ? '模型通知' : 'Model notifications')}
                            </button>
                          )}
                          {application.permissions.manageRuntime && (
                            <button
                              type="button"
                              onClick={() => setTokenInstallation(installation.pid)}
                              disabled={tokenInstallation !== null}
                              aria-expanded={tokenInstallation === installation.pid}
                              className="min-w-0 rounded-md border border-indigo-200 px-2.5 py-1.5 text-xs font-medium text-indigo-700 disabled:opacity-40 dark:border-indigo-800 dark:text-indigo-300"
                              data-testid={`open-platform-tokens-${installation.pid}`}
                            >
                              {t('openPlatform.tokens.open', undefined, locale.startsWith('zh') ? '快捷接入 Token' : 'Quick integration tokens')}
                            </button>
                          )}
                          {application.permissions.manageRuntime && (
                            <button
                              type="button"
                              onClick={() => void loadCredentials(installation.pid)}
                              className="min-w-0 rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200"
                            >
                              {t('openPlatform.viewCredentials', undefined, 'View credentials')}
                            </button>
                          )}
                          {application.permissions.manageRuntime && (
                            <button
                              type="button"
                              onClick={() => beginEditScopes(installation)}
                              disabled={installation.status !== 'active'}
                              className="min-w-0 rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40 dark:border-gray-700 dark:text-gray-200"
                            >
                              {t('openPlatform.editScopes', undefined, 'Edit scopes')}
                            </button>
                          )}
                          {application.permissions.manageRuntime && (
                            <button
                              type="button"
                              onClick={() => void createCredential(installation.pid)}
                              disabled={installation.status !== 'active'}
                              className="inline-flex min-w-0 items-center justify-center gap-1 rounded-md bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-gray-700 disabled:opacity-40 dark:bg-white dark:text-gray-900"
                            >
                              <KeyIcon className="h-3.5 w-3.5" />
                              {t('openPlatform.newCredential', undefined, 'New credential')}
                            </button>
                          )}
                          {installation.status === 'active' &&
                            application.permissions.manageRuntime && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingDisable({
                                    kind: 'installation',
                                    pid: installation.pid,
                                    name: t(
                                      `openPlatform.environment.${installation.environment}`,
                                      undefined,
                                      installation.environment,
                                    ),
                                  })
                                }
                                className="rounded-md p-2 text-red-600 hover:bg-red-50"
                                aria-label={t(
                                  'openPlatform.disableInstallation',
                                  undefined,
                                  'Disable installation',
                                )}
                              >
                                <TrashIcon className="h-4 w-4" />
                              </button>
                            )}
                        </div>
                      </div>
                      <p className="mt-3 text-xs text-gray-400">
                        {t('openPlatform.rateLimit', undefined, 'Rate limit')}:{' '}
                        {installation.rateLimitPerMinute}/min
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {installation.scopes.map((scope) => (
                          <span
                            key={scope}
                            className="rounded-full bg-slate-100 px-2 py-1 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          >
                            {scope}
                          </span>
                        ))}
                      </div>
                      {application.permissions.manageRuntime && tokenInstallation === installation.pid && (
                        <IntegrationTokenPanel key={installation.pid} installationPid={installation.pid} appId={application.pid}
                          active={application.status === 'active' && installation.status === 'active'}
                          onClose={() => setTokenInstallation(null)} />
                      )}
                      {application.permissions.manageRuntime && credentials[installation.pid] && (
                        <CredentialList
                          installationPid={installation.pid}
                          active={
                            application.status === 'active' && installation.status === 'active'
                          }
                          credentials={credentials[installation.pid]}
                          onRevoke={(credential) =>
                            setPendingRevoke({ installationPid: installation.pid, credential })
                          }
                          onRotate={(credential) => {
                            setRotationGraceMinutes(1440);
                            setPendingRotate({ installationPid: installation.pid, credential });
                          }}
                          t={t}
                        />
                      )}
                      {application.permissions.readOperations &&
                        operationsInstallation === installation.pid && (
                          <OpenPlatformOperationsPanel installationPid={installation.pid} canReadBodies={application.permissions.manageRuntime} />
                        )}
                      {access.platformAdmin &&
                        application.permissions.manageRuntime &&
                        grantInstallation === installation.pid && (
                          <OpenApiInstallationGrantEditor
                            installationPid={installation.pid}
                            active={installation.status === 'active'}
                            scopes={installation.scopes}
                            onClose={() => setGrantInstallation(null)}
                          />
                        )}
                      {access.canManageModelNotifications && application.permissions.manageRuntime &&
                        notificationInstallation === installation.pid && (
                          <OpenApiInstallationNotificationEditor
                            installationPid={installation.pid}
                            active={application.status === 'active' && installation.status === 'active'}
                            scopes={installation.scopes}
                            onClose={() => setNotificationInstallation(null)}
                          />
                        )}
                    </div>
                  ))
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {showCreate && (
        <Dialog
          title={t('openPlatform.createTitle', undefined, 'Create external application')}
          onClose={() => setShowCreate(false)}
          footer={
            <DialogActions
              onCancel={() => setShowCreate(false)}
              onConfirm={() => void createApplication()}
              confirmDisabled={creating || !appName.trim()}
              confirmText={t('common.create', undefined, 'Create')}
              cancelText={t('common.cancel', undefined, 'Cancel')}
            />
          }
        >
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-200">
            {t('openPlatform.name', undefined, 'Application name')}
            <input
              value={appName}
              onChange={(event) => setAppName(event.target.value)}
              maxLength={160}
              autoFocus
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-950"
              data-testid="open-platform-app-name"
            />
          </label>
          <label className="mt-4 block text-sm font-medium text-gray-700 dark:text-gray-200">
            {t('openPlatform.description', undefined, 'Description')}
            <textarea
              value={appDescription}
              onChange={(event) => setAppDescription(event.target.value)}
              maxLength={1000}
              rows={3}
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-950"
            />
          </label>
        </Dialog>
      )}

      {managingMembers && (
        <Dialog
          title={t('openPlatform.manageMembers', undefined, 'Manage members')}
          onClose={() => setManagingMembers(null)}
          footer={
            <DialogActions
              onCancel={() => setManagingMembers(null)}
              onConfirm={() => void saveMember()}
              confirmDisabled={!memberPid}
              confirmText={t('common.save', undefined, 'Save')}
              cancelText={t('common.cancel', undefined, 'Cancel')}
            />
          }
        >
          <div className="space-y-2">
            {managingMembers.members.map((member) => {
              const isSoleOwner = member.role === 'owner' &&
                managingMembers.members.filter((candidate) => candidate.role === 'owner').length === 1;
              const guidanceId = `member-owner-guidance-${member.userPid}`;
              return (
              <div
                key={member.userPid}
                className="flex items-center justify-between rounded-lg border border-gray-200 p-3 dark:border-gray-700"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-gray-900 dark:text-white">
                    {member.displayName}
                  </p>
                  <p className="text-xs text-gray-500">
                    {t(`openPlatform.role.${member.role}`, undefined, member.role)}
                  </p>
                  {isSoleOwner && (
                    <p id={guidanceId} className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      {t('openPlatform.lastOwnerGuidance', undefined, 'Add another owner before removing the last owner.')}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void removeMember(managingMembers, member)}
                  disabled={isSoleOwner}
                  aria-describedby={isSoleOwner ? guidanceId : undefined}
                  className="rounded p-2 text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-30"
                  aria-label={`${t('openPlatform.removeMember', undefined, 'Remove member')} ${member.displayName}`}
                >
                  <TrashIcon className="h-4 w-4" />
                </button>
              </div>
              );
            })}
          </div>
          <div className="mt-5 border-t border-gray-200 pt-4 dark:border-gray-700">
            <MemberPicker
              label={t('openPlatform.member', undefined, 'Member')}
              value={memberPid}
              onChange={(value) => setMemberPid(typeof value === 'string' ? value : undefined)}
            />
            <label className="mt-3 block text-sm font-medium text-gray-700 dark:text-gray-200">
              {t('openPlatform.memberRole', undefined, 'Role')}
              <select
                value={memberRole}
                onChange={(event) => setMemberRole(event.target.value as ApplicationMember['role'])}
                className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-950"
              >
                {(['viewer', 'maintainer', 'owner'] as const).map((role) => (
                  <option key={role} value={role}>
                    {t(`openPlatform.role.${role}`, undefined, role)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </Dialog>
      )}

      {installingApp && (
        <Dialog
          title={t('openPlatform.installTitle', undefined, 'Install application')}
          onClose={() => setInstallingApp(null)}
          footer={
            <DialogActions
              onCancel={() => setInstallingApp(null)}
              onConfirm={() => void install()}
              confirmDisabled={
                selectedScopes.size === 0 || rateLimitPerMinute < 1 || rateLimitPerMinute > 100000
              }
              confirmText={t('openPlatform.install', undefined, 'Install')}
              cancelText={t('common.cancel', undefined, 'Cancel')}
            />
          }
        >
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-200">
            {t('openPlatform.environmentLabel', undefined, 'Environment')}
            <select
              value={environment}
              onChange={(event) =>
                setEnvironment(event.target.value as Installation['environment'])
              }
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-950"
            >
              <option value="development">
                {t('openPlatform.environment.development', undefined, 'Development')}
              </option>
              <option value="staging">
                {t('openPlatform.environment.staging', undefined, 'Staging')}
              </option>
              <option value="production">
                {t('openPlatform.environment.production', undefined, 'Production')}
              </option>
            </select>
          </label>
          <label className="mt-4 block text-sm font-medium text-gray-700 dark:text-gray-200">
            {t('openPlatform.rateLimitPerMinute', undefined, 'Requests per minute')}
            <input
              type="number"
              min={1}
              max={100000}
              value={rateLimitPerMinute}
              onChange={(event) => setRateLimitPerMinute(Number(event.target.value))}
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-950"
              data-testid="open-platform-rate-limit"
            />
          </label>
          <fieldset className="mt-4">
            <legend className="text-sm font-medium text-gray-700 dark:text-gray-200">
              {t('openPlatform.scopes', undefined, 'Scopes')}
            </legend>
            <p className="mb-2 text-xs text-gray-500">
              {t(
                'openPlatform.minimumScopes',
                undefined,
                'Grant only the capabilities this installation needs.',
              )}
            </p>
            <div className="space-y-2">
              {scopeCatalog.map((scope) => (
                <label
                  key={scope}
                  className="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 p-3 text-sm dark:border-gray-700"
                >
                  <input
                    type="checkbox"
                    checked={selectedScopes.has(scope)}
                    onChange={() =>
                      setSelectedScopes((current) => {
                        const next = new Set(current);
                        next.has(scope) ? next.delete(scope) : next.add(scope);
                        return next;
                      })
                    }
                  />
                  <code>{scope}</code>
                </label>
              ))}
            </div>
          </fieldset>
        </Dialog>
      )}

      {secret && (
        <Dialog
          title={t('openPlatform.secretTitle', undefined, 'Save this credential now')}
          onClose={() => setSecret(null)}
          footer={
            <DialogActions
              onCancel={() => setSecret(null)}
              onConfirm={() => setSecret(null)}
              confirmText={t('openPlatform.saved', undefined, 'I saved it')}
              cancelText={t('common.cancel', undefined, 'Cancel')}
              hideCancel
            />
          }
        >
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            {t(
              'openPlatform.secretWarning',
              undefined,
              'The client secret is shown once. AuraBoot stores only its hash.',
            )}
          </div>
          <SecretRow
            label="client_id"
            value={secret.clientId}
            onCopy={copy}
            copyLabel={t('common.copy', undefined, 'Copy')}
          />
          <SecretRow
            label="client_secret"
            value={secret.clientSecret}
            onCopy={copy}
            copyLabel={t('common.copy', undefined, 'Copy')}
          />
        </Dialog>
      )}

      {pendingRevoke && (
        <Dialog
          title={t('openPlatform.revokeTitle', undefined, 'Revoke credential?')}
          onClose={() => setPendingRevoke(null)}
          footer={
            <DialogActions
              onCancel={() => setPendingRevoke(null)}
              onConfirm={() => void revokeCredential()}
              confirmText={t('openPlatform.revoke', undefined, 'Revoke')}
              cancelText={t('common.cancel', undefined, 'Cancel')}
              destructive
            />
          }
        >
          <p className="text-sm text-gray-600 dark:text-gray-300">
            {t(
              'openPlatform.revokeWarning',
              undefined,
              'Existing access tokens issued by this credential will stop working immediately.',
            )}
          </p>
          <code className="mt-3 block rounded bg-gray-100 p-2 text-xs dark:bg-gray-800">
            {pendingRevoke.credential.clientId}
          </code>
        </Dialog>
      )}

      {pendingRotate && (
        <Dialog
          title={t('openPlatform.rotateTitle', undefined, 'Rotate credential')}
          onClose={() => setPendingRotate(null)}
          footer={
            <DialogActions
              onCancel={() => setPendingRotate(null)}
              onConfirm={() => void rotateCredential()}
              confirmDisabled={rotationGraceInvalid}
              confirmText={t('openPlatform.rotate', undefined, 'Rotate')}
              cancelText={t('common.cancel', undefined, 'Cancel')}
            />
          }
        >
          <p className="text-sm text-gray-600 dark:text-gray-300">
            {t(
              'openPlatform.rotateWarning',
              undefined,
              'A new secret is created now. The previous credential can issue tokens until its grace period ends; tokens already issued expire at their normal short TTL.',
            )}
          </p>
          <label className="mt-4 block text-sm font-medium text-gray-700 dark:text-gray-200">
            {t('openPlatform.graceMinutes', undefined, 'Grace period (minutes)')}
            <input
              type="number"
              min={5}
              max={10080}
              value={rotationGraceMinutes}
              aria-invalid={rotationGraceInvalid}
              aria-describedby="open-platform-rotation-grace-range"
              onChange={(event) => setRotationGraceMinutes(Number(event.target.value))}
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-950"
            />
          </label>
          <p
            id="open-platform-rotation-grace-range"
            className="text-text-muted mt-2 text-sm"
            role={rotationGraceInvalid ? 'alert' : undefined}
          >
            {t(
              'openPlatform.graceRange',
              undefined,
              'Enter a whole number from 5 to 10080 minutes.',
            )}
          </p>
        </Dialog>
      )}

      {editingScopes && (
        <Dialog
          title={t('openPlatform.editScopes', undefined, 'Edit scopes')}
          onClose={() => setEditingScopes(null)}
          footer={
            <DialogActions
              onCancel={() => setEditingScopes(null)}
              onConfirm={() => void updateScopes()}
              confirmDisabled={selectedScopes.size === 0}
              confirmText={t('common.save', undefined, 'Save')}
              cancelText={t('common.cancel', undefined, 'Cancel')}
            />
          }
        >
          <p className="text-sm text-amber-700 dark:text-amber-300">
            {t(
              'openPlatform.scopeRevokeWarning',
              undefined,
              'Saving a new scope set immediately revokes existing access tokens for this installation.',
            )}
          </p>
          <div className="mt-4 space-y-2">
            {scopeCatalog.map((scope) => (
              <label
                key={scope}
                className="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 p-3 text-sm dark:border-gray-700"
              >
                <input
                  type="checkbox"
                  checked={selectedScopes.has(scope)}
                  onChange={() =>
                    setSelectedScopes((current) => {
                      const next = new Set(current);
                      next.has(scope) ? next.delete(scope) : next.add(scope);
                      return next;
                    })
                  }
                />
                <code>{scope}</code>
              </label>
            ))}
          </div>
        </Dialog>
      )}

      {pendingDisable && (
        <Dialog
          title={t('openPlatform.disableTitle', undefined, 'Disable access?')}
          onClose={() => setPendingDisable(null)}
          footer={
            <DialogActions
              onCancel={() => setPendingDisable(null)}
              onConfirm={() => void disableTarget()}
              confirmText={t('openPlatform.disable', undefined, 'Disable')}
              cancelText={t('common.cancel', undefined, 'Cancel')}
              destructive
            />
          }
        >
          <p className="text-sm text-gray-600 dark:text-gray-300">
            {t(
              'openPlatform.disableWarning',
              undefined,
              'This immediately revokes active tokens. The action cannot be undone from this screen.',
            )}
          </p>
          <code className="mt-3 block rounded bg-gray-100 p-2 text-xs dark:bg-gray-800">
            {pendingDisable.name}
          </code>
        </Dialog>
      )}
    </main>
  );
}

function CredentialList({
  installationPid,
  active,
  credentials,
  onRevoke,
  onRotate,
  t,
}: {
  installationPid: string;
  active: boolean;
  credentials: Credential[];
  onRevoke: (credential: Credential) => void;
  onRotate: (credential: Credential) => void;
  t: (key: string, params?: Record<string, any>, fallback?: string) => string;
}) {
  return (
    <div
      className="mt-4 border-t border-gray-100 pt-3 dark:border-gray-800"
      data-testid={`open-platform-credentials-${installationPid}`}
    >
      {!active && (
        <p className="mb-2 text-xs text-gray-500 dark:text-gray-400" role="status">
          {t('openPlatform.disabled', undefined, 'Access disabled and active tokens revoked')}
        </p>
      )}
      {credentials.length === 0 ? (
        <p className="text-xs text-gray-400">
          {t('openPlatform.noCredentials', undefined, 'No credentials')}
        </p>
      ) : (
        <div className="space-y-2">
          {credentials.map((credential) => (
            <div
              key={credential.pid}
              data-testid={`open-platform-credential-${credential.pid}`}
              className="flex items-center justify-between rounded bg-gray-50 px-3 py-2 dark:bg-gray-950"
            >
              <div>
                <code className="text-xs text-gray-700 dark:text-gray-200">
                  {credential.clientId}
                </code>
                <div className="mt-1 flex items-center gap-2">
                  <StatusBadge status={credential.status} t={t} />
                  {credential.lastUsedAt && (
                    <span className="text-[11px] text-gray-400">
                      {t('openPlatform.lastUsed', undefined, 'Last used')}{' '}
                      {new Date(credential.lastUsedAt).toLocaleString()}
                    </span>
                  )}
                </div>
                {credential.expiresAt && (
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    <span>{t('openPlatform.credentialExpires', undefined, 'Expires')}</span>{' '}
                    <time dateTime={credential.expiresAt}>
                      {new Date(credential.expiresAt).toLocaleString()}
                    </time>
                  </p>
                )}
              </div>
              {credential.status === 'active' && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onRotate(credential)}
                    disabled={!active}
                    title={
                      !active
                        ? t(
                            'openPlatform.disabled',
                            undefined,
                            'Access disabled and active tokens revoked',
                          )
                        : undefined
                    }
                    className="rounded px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {t('openPlatform.rotate', undefined, 'Rotate')}
                  </button>
                  <button
                    type="button"
                    onClick={() => onRevoke(credential)}
                    className="rounded p-2 text-red-600 hover:bg-red-50"
                    aria-label={t('openPlatform.revoke', undefined, 'Revoke')}
                  >
                    <TrashIcon className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StatusBadge({
  status,
  t,
}: {
  status: string;
  t: (key: string, params?: Record<string, any>, fallback?: string) => string;
}) {
  const active = status === 'active' || status === 'success';
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${active ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300'}`}
    >
      {active && <CheckIcon className="h-3 w-3" />}
      {t(`openPlatform.status.${status}`, undefined, status)}
    </span>
  );
}

function SecretRow({
  label,
  value,
  onCopy,
  copyLabel,
}: {
  label: string;
  value: string;
  onCopy: (value: string) => Promise<void>;
  copyLabel: string;
}) {
  return (
    <div className="mt-4">
      <span className="text-xs font-medium text-gray-500">{label}</span>
      <div className="mt-1 flex items-center gap-2 rounded-lg bg-gray-950 p-3 text-white">
        <code className="min-w-0 flex-1 text-xs break-all">{value}</code>
        <button
          type="button"
          onClick={() => void onCopy(value)}
          className="rounded p-1.5 hover:bg-gray-800"
          aria-label={`${copyLabel} ${label}`}
        >
          <ClipboardDocumentIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

function Dialog({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl bg-white shadow-xl dark:bg-gray-900"
      >
        <h2 className="shrink-0 px-5 pt-5 text-lg font-semibold text-gray-950 dark:text-white">
          {title}
        </h2>
        <div className="mt-4 min-h-0 overflow-y-auto px-5 pb-5">{children}</div>
        {footer}
      </section>
    </div>
  );
}

function DialogActions({
  onCancel,
  onConfirm,
  confirmText,
  cancelText,
  confirmDisabled,
  destructive,
  hideCancel,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  confirmText: string;
  cancelText: string;
  confirmDisabled?: boolean;
  destructive?: boolean;
  hideCancel?: boolean;
}) {
  return (
    <div className="flex shrink-0 justify-end gap-2 border-t border-gray-100 bg-white px-5 py-4 dark:border-gray-800 dark:bg-gray-900">
      {!hideCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 dark:border-gray-700 dark:text-gray-200"
        >
          {cancelText}
        </button>
      )}
      <button
        type="button"
        onClick={onConfirm}
        disabled={confirmDisabled}
        className={`rounded-lg px-3 py-2 text-sm font-medium text-white disabled:opacity-40 ${destructive ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}
      >
        {confirmText}
      </button>
    </div>
  );
}
