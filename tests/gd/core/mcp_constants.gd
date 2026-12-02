class_name MCPConstants

const LOCALHOST_BIND_ADDRESS = "127.0.0.1"
const PORT_MIN = 1
const PORT_MAX = 65535
# SEE-1694 §SPEC-102: handshake protocol self-report, first version 1. The
# server treats an absent protocol field as 1, so only future breaking
# protocol changes bump this.
const PROTOCOL_VERSION = 1
