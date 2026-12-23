-- Run from the project root. CI supplies the module extracted from the npm tarball.
local module_path = arg[1] or "module/events.lua"
local sent = {}
package.preload["modules/clusterio/api"] = function()
	return {send_json = function(channel, payload)
		assert(channel == "chat_relay")
		table.insert(sent, payload)
	end}
end
local e = {
	on_pre_player_died = 1, on_achievement_gained = 2, on_player_joined_game = 3,
	on_player_left_game = 4, on_cargo_pod_finished_ascending = 5, on_research_finished = 6, on_forces_merged = 7,
}
local reason = {quit = 0, afk = 1, kicked = 2, kicked_and_deleted = 3, switching_servers = 4}
defines = {events = e, disconnect_reason = reason}
local players = {{name = "Ada"}, {name = "Bob", valid = true}}
game = {get_player = function(index) return players[index] end, connected_players = players}

local events = dofile(module_path).events
local function check(id, event, expected)
	sent = {}
	events[id](event)
	if not expected then
		assert(#sent == 0, "unexpected notification")
		return
	end
	assert(#sent == 1, "expected one notification")
	for key, value in pairs(expected) do
		assert(sent[1][key] == value, "wrong " .. key)
	end
	for key in pairs(sent[1]) do
		assert(expected[key] ~= nil, "unexpected " .. key)
	end
end

local died = e.on_pre_player_died
check(died, {player_index = 1, cause = {valid = true, name = "big-biter", type = "unit"}},
	{kind = "DEATH", player = "Ada", cause = "big-biter"})
check(died, {player_index = 1, cause = {valid = false}}, {kind = "DEATH", player = "Ada"})
check(died, {player_index = 1}, {kind = "DEATH", player = "Ada"})
check(died, {player_index = 1, cause = {valid = true, type = "character", player = players[2]}},
	{kind = "DEATH", player = "Ada", killer = "Bob"})
check(died, {player_index = 1, cause = {valid = true, type = "character", name = "character"}},
	{kind = "DEATH", player = "Ada", cause = "character"})
check(died, {player_index = 3})

for index, player in ipairs(players) do
	check(e.on_achievement_gained, {player_index = index, achievement = {name = "getting-on-track"}},
		{kind = "ACHIEVEMENT", player = player.name, achievement = "getting-on-track"})
end

check(e.on_player_joined_game, {player_index = 1}, {kind = "JOIN", player = "Ada", online = 2})
check(e.on_player_left_game, {player_index = 1, reason = reason.afk},
	{kind = "LEAVE", player = "Ada", reason = "was afk", reasonCode = "afk", online = 2})
check(e.on_player_left_game, {player_index = 1, reason = reason.switching_servers},
	{kind = "LEAVE", player = "Ada", reason = "is switching servers", reasonCode = "switching_servers", online = 2})
check(e.on_player_left_game, {player_index = 1, reason = 99},
	{kind = "LEAVE", player = "Ada", reason = "left the game", online = 2})
check(e.on_player_left_game, {player_index = 1, reason = reason.kicked})
check(e.on_player_left_game, {player_index = 1, reason = reason.kicked_and_deleted})

storage = {}
-- `milestone` is the announced count, or nil when the launch must stay silent.
local function launch(count, milestone, index)
	check(e.on_cargo_pod_finished_ascending, {
		launched_by_rocket = true, cargo_pod = {valid = true, force = {index = index or 1, rockets_launched = count}},
	}, milestone and {kind = "ROCKET", count = milestone})
end
launch(0)
for _, n in ipairs({1, 2, 5, 10, 20, 50, 100, 200, 500, 1000}) do
	launch(n, n)
	launch(n) -- another pod reports the same total
end
launch(1500)
local skipped = {[1000000] = 500000, [2000000000] = 1000000000} -- passed since the previous launch below
for _, n in ipairs({2000, 5000, 10000, 20000, 50000, 1000000, 2000000000}) do
	launch(n - 1, skipped[n])
	launch(n, n)
	launch(n + 1)
end
launch(2500000000)

-- Overlapping launches skip the exact total. Announce the milestone late, and only once.
launch(999, nil, 3)
launch(1001, 1000, 3)
launch(1001, nil, 3)
launch(1999, nil, 3)
launch(2002, 2000, 3)
launch(10001, 10000, 3) -- several at once announce only the highest

-- An existing save must not announce a milestone it passed before this history existed.
launch(1234, nil, 4)
launch(1999, nil, 4)
launch(2001, 2000, 4)

launch(2000, 2000, 2)
events = dofile(module_path).events -- the same save after a reload
launch(2000, nil, 2)
launch(2000000000)
launch(5000, 5000, 2)
launch(2000, nil, 2) -- a script reset the force's launch counter
check(e.on_forces_merged, {source_index = 2})
launch(5000, 5000, 2) -- a new force can reuse the deleted force's index
launch(2000000000) -- the other force keeps its history
check(e.on_cargo_pod_finished_ascending, {launched_by_rocket = true, cargo_pod = {valid = false}})
check(e.on_cargo_pod_finished_ascending, {launched_by_rocket = false})

check(e.on_research_finished, {by_script = true})
check(e.on_research_finished, {research = {name = "automation"}}, {kind = "RESEARCH", technology = "automation"})
check(e.on_research_finished, {research = {
	name = "mining-productivity-4", research_unit_count_formula = "100*L", level = 7, researched = false,
}}, {kind = "RESEARCH", technology = "mining-productivity-4", level = 6})
check(e.on_research_finished, {research = {
	name = "capped-1", research_unit_count_formula = "100*L", level = 3, researched = true,
}}, {kind = "RESEARCH", technology = "capped-1", level = 3})

-- Older versions without optional event IDs must still load the other handlers.
e.on_achievement_gained = nil
e.on_cargo_pod_finished_ascending = nil
defines.disconnect_reason = nil
events = dofile(module_path).events
assert(events[died])
check(e.on_player_left_game, {player_index = 1},
	{kind = "LEAVE", player = "Ada", reason = "left the game", online = 2})
