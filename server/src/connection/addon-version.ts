// SEE-1677 S0: server-side handshake gate over the addon's self-reported
// version. 运行期纪律（SEE-1675 方案补遗 1 L-5）: SUPPORTED_ADDON_MAJOR_VERSIONS
// must cover the in-service addon major (addons/godot_mcp/plugin.cfg, 4.x).
// A release-please major bump must confirm/extend this set BEFORE the version
// commit reaches the branch the 规范检出 tracks.
export const SUPPORTED_ADDON_MAJOR_VERSIONS: readonly number[] = [4];

export type AddonVersionGateFailure = 'missing' | 'unparseable' | 'unsupported_major';

export type AddonVersionGate =
  | { compatible: true; addonMajor: number }
  | { compatible: false; reason: AddonVersionGateFailure; addonMajor: number | null };

// The addon reports its plugin.cfg version ("4.1.0"). A version is decidable
// only when a leading integer major is followed by a dot; an absent/blank
// field is `missing`, anything else undecodable is `unparseable` — both fail
// closed (S0 契约: 版本缺失或不可解析按具名失败处理).
export function evaluateAddonVersionGate(addonVersion: string | undefined | null): AddonVersionGate {
  if (addonVersion === undefined || addonVersion === null || addonVersion.trim() === '') {
    return { compatible: false, reason: 'missing', addonMajor: null };
  }
  const match = /^(\d+)\./.exec(addonVersion.trim());
  if (!match) {
    return { compatible: false, reason: 'unparseable', addonMajor: null };
  }
  const addonMajor = Number(match[1]);
  if (!SUPPORTED_ADDON_MAJOR_VERSIONS.includes(addonMajor)) {
    return { compatible: false, reason: 'unsupported_major', addonMajor };
  }
  return { compatible: true, addonMajor };
}

// Human-readable body of the named failure: names the reason, the offending
// version, the supported majors, and the server build — enough to act on in
// a launcher log or MCP error without opening the source.
export function describeAddonVersionGateFailure(
  gate: Extract<AddonVersionGate, { compatible: false }>,
  context: { serverVersion: string; serverBuildSha: string; addonVersion: string | null }
): string {
  const supported = SUPPORTED_ADDON_MAJOR_VERSIONS.join(', ');
  switch (gate.reason) {
    case 'missing':
      return `Addon did not report a version in the mcp_handshake response — server ${context.serverVersion} (build ${context.serverBuildSha}) supports addon major versions: ${supported}`;
    case 'unparseable':
      return `Addon reported an unparseable version "${context.addonVersion ?? ''}" — server ${context.serverVersion} (build ${context.serverBuildSha}) supports addon major versions: ${supported}`;
    case 'unsupported_major':
      return `Addon major version ${gate.addonMajor} is not supported by this server (addon "${context.addonVersion ?? ''}", server ${context.serverVersion}, build ${context.serverBuildSha}) — supported addon major versions: ${supported}`;
  }
}
