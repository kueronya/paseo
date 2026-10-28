import {
  buildLocalServiceHostname,
  buildPublicServiceHostname,
  buildPublicServiceProxyUrl,
  type WorkspaceServiceIdentity,
} from "../server/service-proxy.js";

// Compatibility boundary for older tests/imports; new service proxy code owns hostname rules.

interface BuildPublicScriptHostnameOptions extends WorkspaceServiceIdentity {
  publicBaseUrl: string;
}

export function buildScriptHostname({
  projectSlug,
  workspaceId,
  scriptName,
}: WorkspaceServiceIdentity): string {
  return buildLocalServiceHostname({ projectSlug, workspaceId, scriptName });
}

export function buildPublicScriptHostname({
  publicBaseUrl,
  ...script
}: BuildPublicScriptHostnameOptions): string {
  return buildPublicServiceHostname({ publicBaseUrl, ...script });
}

export function buildPublicScriptProxyUrl(options: BuildPublicScriptHostnameOptions): string {
  return buildPublicServiceProxyUrl(options);
}
