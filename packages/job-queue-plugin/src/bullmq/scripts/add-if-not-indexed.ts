import { CustomScriptDefinition } from '../types';

// language=Lua
const script = `--[[
  Adds jobs to the indexed set of one state, skipping a job which has been removed, or which is
  already indexed under another state.
    Input:
      KEYS[1]         the indexed set to add to
      KEYS[2..7]      the indexed sets of the other states
      ARGV[1]         job key prefix (e.g. "bull:vendure-job-queue:")
      ARGV[2..]       score, job id pairs
]]
local rcall = redis.call
local jobKeyPrefix = ARGV[1]

for i = 2, #ARGV, 2 do
    local jobId = ARGV[i + 1]
    local skip = rcall('EXISTS', jobKeyPrefix .. jobId) == 0
    for k = 2, #KEYS do
        if skip then
            break
        end
        skip = rcall('ZSCORE', KEYS[k], jobId) ~= false
    end
    if not skip then
        rcall('ZADD', KEYS[1], ARGV[i], jobId)
    end
end
`;

export const addIfNotIndexed: CustomScriptDefinition<null, Array<string | number>> = {
    script,
    numberOfKeys: 7,
    name: 'addIfNotIndexed',
};
