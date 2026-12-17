import { CustomScriptDefinition } from '../types';

// language=Lua
const script = `--[[
  Adds jobs to the indexed set of one state, skipping a job which is already indexed under
  another state.
    Input:
      KEYS[1]         the indexed set to add to
      KEYS[2..7]      the indexed sets of the other states
      ARGV            score, job id pairs
]]
local rcall = redis.call

for i = 1, #ARGV, 2 do
    local jobId = ARGV[i + 1]
    local indexed = false
    for k = 2, #KEYS do
        if rcall('ZSCORE', KEYS[k], jobId) then
            indexed = true
            break
        end
    end
    if not indexed then
        rcall('ZADD', KEYS[1], ARGV[i], jobId)
    end
end
`;

export const addIfNotIndexed: CustomScriptDefinition<null, Array<string | number>> = {
    script,
    numberOfKeys: 7,
    name: 'addIfNotIndexed',
};
