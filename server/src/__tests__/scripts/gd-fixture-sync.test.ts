import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repoRoot = resolve(__dirname, '..', '..', '..', '..');

// SEE-1694 返修: every .gd production source mirrored into the tests/gd GUT
// fixture must stay byte-identical to its original — gqt mutation resolves
// its targets against the fixture project root, so a drifted copy makes the
// fixture describe code the production tree does not contain (first-round
// review found exactly this). This guard fails naming the drifted files.
const FIXTURE_MIRRORS: Array<{ fixture: string; production: string }> = [
  { fixture: 'commands/system_commands.gd', production: 'commands/system_commands.gd' },
  { fixture: 'core/base_command.gd', production: 'core/base_command.gd' },
  { fixture: 'core/mcp_constants.gd', production: 'core/mcp_constants.gd' },
  { fixture: 'core/mcp_log.gd', production: 'core/mcp_log.gd' },
  { fixture: 'core/mcp_utils.gd', production: 'core/mcp_utils.gd' },
  { fixture: 'game_bridge/mcp_qa.gd', production: 'game_bridge/mcp_qa.gd' },
  { fixture: 'game_bridge/mcp_runtime_state_sampler.gd', production: 'game_bridge/mcp_runtime_state_sampler.gd' },
];

describe('tests/gd fixture mirrors (production-source drift guard)', () => {
  it('every fixture mirror is byte-identical to its production source', () => {
    const drifted: string[] = [];
    for (const { fixture, production } of FIXTURE_MIRRORS) {
      const fixtureBytes = readFileSync(resolve(repoRoot, 'tests', 'gd', fixture));
      const productionBytes = readFileSync(resolve(repoRoot, production));
      if (!fixtureBytes.equals(productionBytes)) {
        drifted.push(`tests/gd/${fixture} != ${production}`);
      }
    }
    expect(drifted).toEqual([]);
  });
});
