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

// SEE-1694 §SPEC-102: the addon self-reports the handshake protocol number in
// the mcp_handshake response; the first release carrying the field reports 1.
// A response WITHOUT the field is treated as protocol 1 so every in-service
// addon (pre-protocol builds) stays compatible; only a present but
// non-integer value, or one outside the support set, is a named failure. The
// plugin.cfg major gate above is unchanged and still decides first.
export const SUPPORTED_ADDON_PROTOCOL_VERSIONS: readonly number[] = [1];

export type AddonProtocolGateFailure = 'unparseable_protocol' | 'unsupported_protocol';

export type AddonProtocolGate =
  | { compatible: true; protocol: number }
  | { compatible: false; reason: AddonProtocolGateFailure; protocol: number | null };

export function evaluateAddonProtocolGate(protocol: unknown): AddonProtocolGate {
  if (protocol === undefined || protocol === null) {
    return { compatible: true, protocol: 1 };
  }
  // The typeof clause is runtime-subsumed by Number.isInteger, but it is the
  // TS narrowing guard (unknown → number); removing it breaks tsc.
  if (typeof protocol !== 'number' || !Number.isInteger(protocol)) {
    return { compatible: false, reason: 'unparseable_protocol', protocol: null };
  }
  if (!SUPPORTED_ADDON_PROTOCOL_VERSIONS.includes(protocol)) {
    return { compatible: false, reason: 'unsupported_protocol', protocol };
  }
  return { compatible: true, protocol };
}

export function describeAddonProtocolGateFailure(
  gate: Extract<AddonProtocolGate, { compatible: false }>,
  context: { serverVersion: string; serverBuildSha: string; protocol: unknown }
): string {
  const supported = SUPPORTED_ADDON_PROTOCOL_VERSIONS.join(', ');
  switch (gate.reason) {
    case 'unparseable_protocol':
      return `Addon reported an unparseable protocol value "${String(context.protocol)}" in the mcp_handshake response — server ${context.serverVersion} (build ${context.serverBuildSha}) supports handshake protocol versions: ${supported}`;
    case 'unsupported_protocol':
      return `Addon handshake protocol ${gate.protocol} is not supported by this server (server ${context.serverVersion}, build ${context.serverBuildSha}) — supported handshake protocol versions: ${supported}`;
  }
}
