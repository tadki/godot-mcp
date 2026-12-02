@addon_version_gate
Feature: 握手具名门禁（SEE-1677 S0）
  server 按 addon 自报版本的主版本比对支持集合：主版本在集合内（含仅
  minor、patch 不同）照常就绪；不在集合内、版本缺失或不可解析为具名失败
  （GodotAddonIncompatibleError），不进入就绪；重连与退避走既有机制。
  构建把提交 SHA 写进 dist，连接诊断回显构建戳（裁决 4 折中）。addon 零改动。

  Scenario: 同主版本（仅 minor、patch 不同）照常就绪
    Given a fake godot bridge answering addon_version "4.9.9"
    When the server connects
    Then the connection is ready
    And a "connected" event was emitted

  Scenario: 主版本不兼容 → 具名失败且不进入就绪
    Given a fake godot bridge answering addon_version "5.0.0"
    When the server connects
    Then the connect attempt fails named "GodotAddonIncompatibleError" with reason "unsupported_major"
    And the connection never became ready
    And the connection schedules a reconnect with the existing backoff

  Scenario: 版本缺失 → 具名失败
    Given a fake godot bridge answering without addon_version
    When the server connects
    Then the connect attempt fails named "GodotAddonIncompatibleError" with reason "missing"
    And the connection never became ready

  Scenario: 版本不可解析 → 具名失败
    Given a fake godot bridge answering addon_version "not-a-version"
    When the server connects
    Then the connect attempt fails named "GodotAddonIncompatibleError" with reason "unparseable"
    And the connection never became ready

  Scenario: protocol 缺失按 1 处理 → 照常就绪（在役 addon 零破坏，SEE-1694 §SPEC-102）
    Given a fake godot bridge answering addon_version "4.1.0"
    When the server connects
    Then the connection is ready
    And a "connected" event was emitted

  Scenario: protocol 等于 1 → 照常就绪
    Given a fake godot bridge answering addon_version "4.1.0" and protocol 1
    When the server connects
    Then the connection is ready
    And a "connected" event was emitted

  Scenario: protocol 2 → 具名失败且不进入就绪
    Given a fake godot bridge answering addon_version "4.1.0" and protocol 2
    When the server connects
    Then the connect attempt fails named "GodotAddonIncompatibleError" with reason "unsupported_protocol"
    And the connection never became ready

  Scenario: protocol 不可解析 → 具名失败且不进入就绪
    Given a fake godot bridge answering addon_version "4.1.0" and protocol "garbage"
    When the server connects
    Then the connect attempt fails named "GodotAddonIncompatibleError" with reason "unparseable_protocol"
    And the connection never became ready

  Scenario: 构建戳在连接诊断回显
    Given a fake godot bridge answering addon_version "4.1.0"
    When the server connects
    Then the connection is ready
    And the connection diagnostics carry a non-empty server build sha
