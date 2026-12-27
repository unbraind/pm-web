import { api } from '../api.js';
import { escHtml } from '../utils.js';
import { isLocalBoard, state } from '../state.js';

/** Provider capability exposed by the project extensions response. */
export interface MaintenanceCapability {
  available: boolean;
  provider: string;
  hint: string;
  installAction?: { method: 'POST'; url: string };
}

/** Independent capability-read status returned alongside the package inventory. */
export type MaintenanceCapabilitiesStatus = { status: 'available' } | {
  status: 'unavailable';
  error: { code: 'capabilities_unavailable'; message: string };
};

/** Render a non-blocking capability warning while package controls remain available. */
export function renderCapabilityWarning(capabilities?: MaintenanceCapabilitiesStatus): string {
  return capabilities?.status === 'unavailable'
    ? `<div role="status">Maintenance actions are temporarily unavailable: ${escHtml(capabilities.error.message)}</div>` : '';
}

/**
 * Render the unavailable state with package management restricted by the server.
 *
 * @param local - The page is a local board, which has no Packages page, so a terminal installs the package.
 */
export function renderMaintenanceRequirement(capability: MaintenanceCapability, local = isLocalBoard()): string {
  if (local) {
    return `<div role="status"><p>This page needs the package ${escHtml(capability.provider)}. Install it in the project folder, then load the page again:</p>
    <pre><code>pm package install ${escHtml(capability.provider.replace(/^pm-/, ''))} --project</code></pre></div>`;
  }
  return `<div role="status"><button class="btn btn-secondary btn-sm" disabled>Requires ${escHtml(capability.provider)}</button>
    <p>${escHtml(capability.hint)}</p>${capability.installAction
      ? '<button class="btn btn-primary btn-sm" onclick="window.__app.showView(\'packages\')">Install / enable in Packages</button>' : ''}</div>`;
}

/** Gate a view's action on fresh project capabilities and retain a disabled state on read failure. */
export async function requireMaintenanceCapability(target: HTMLElement, action: 'normalize' | 'comments-audit' | 'dedupe-audit' | 'reindex'): Promise<boolean> {
  const pid = state.currentProject?.id;
  if (!pid) return false;
  try {
    const data = await api<{ maintenance?: Record<string, MaintenanceCapability>; capabilities?: MaintenanceCapabilitiesStatus; canManagePackages: boolean }>('GET', `/projects/${pid}/extensions`);
    if (state.currentProject?.id !== pid || document.getElementById(target.id) !== target) return false;
    if (data.capabilities?.status === 'unavailable') {
      target.innerHTML = renderCapabilityWarning(data.capabilities);
      return false;
    }
    const capability = data.maintenance?.[action];
    if (!capability) throw new Error('Missing maintenance capability.');
    if (!capability.available) {
      target.innerHTML = renderMaintenanceRequirement(capability);
      return false;
    }
    if ((action === 'normalize' || action === 'reindex') && !data.canManagePackages) {
      target.innerHTML = '<div role="status">This action requires project edit permission.</div>';
      return false;
    }
    return true;
  } catch (error: unknown) {
    if (state.currentProject?.id === pid && document.getElementById(target.id) === target) {
      target.innerHTML = `<div role="status">Cannot check provider availability: ${escHtml(error instanceof Error ? error.message : String(error))}</div>`;
    }
    return false;
  }
}
