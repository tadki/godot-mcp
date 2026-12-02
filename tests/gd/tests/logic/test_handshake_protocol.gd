extends GutTest

## SEE-1694 §SPEC-102: the mcp_handshake response self-reports the handshake
## protocol as an integer, first version 1. SpyCmd stubs the outward _success
## leg and captures the payload (SpyQa pattern from test_qa_dispatch.gd) —
## headless fixture never touches real MCPUtils response shaping.

const SystemCommandsScript = preload("res://commands/system_commands.gd")


class SpyCmd:
	extends "res://commands/system_commands.gd"
	var captured: Array = []

	func _success(result: Dictionary) -> Dictionary:
		captured.append(result)
		return {"status": "success", "result": result}


func test_handshake_response_reports_protocol_version_one_as_integer() -> void:
	var cmd := SpyCmd.new()
	var response := cmd.mcp_handshake({"server_version": "test-server"})
	assert_eq((cmd.captured as Array).size(), 1)
	var payload: Dictionary = (cmd.captured as Array)[0]
	assert_eq(typeof(payload.get("protocol")), TYPE_INT)
	assert_eq(int(payload.get("protocol", 0)), 1)
