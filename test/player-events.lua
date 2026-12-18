-- Run against the packed module in CI. Only the Factorio and Clusterio boundaries are mocked.
local sent = {}
package.preload["modules/clusterio/api"] = function()
	return {send_json = function(channel, payload)
		assert(channel == "chat_relay")
		table.insert(sent, payload)
	end}
end
local e = {
	on_pre_player_died = 1, on_player_joined_game = 2, on_player_left_game = 3,
	on_cargo_pod_finished_ascending = 4, on_research_finished = 5,
}
local reasons = {
	quit = 0, dropped = 1, reconnect = 2, wrong_input = 3, desync_limit_reached = 4,
	cannot_keep_up = 5, afk = 6, kicked = 7, kicked_and_deleted = 8, banned = 9, switching_servers = 10,
}
defines = {events = e, disconnect_reason = reasons}
local players = {{name = "Ada"}}
game = {get_player = function(index) return players[index] end, connected_players = players}
local handlers = dofile(arg[1] or "module/events.lua").events
local function check(event, data, kind, text)
	sent = {}
	handlers[event](data)
	if not kind then
		assert(#sent == 0)
		return
	end
	assert(#sent == 1 and sent[1].kind == kind)
	assert(sent[1].line:find(text, 1, true), sent[1].line)
end
check(e.on_player_joined_game, {player_index = 1}, "JOIN", "joined the game (1)")
check(e.on_player_left_game, {player_index = 1, reason = reasons.kicked})
check(e.on_player_left_game, {player_index = 1, reason = 999}, "LEAVE", "left the game")
check(e.on_pre_player_died, {player_index = 1}, "DEATH", "unknown reason")
check(e.on_pre_player_died, {player_index = 1, cause = {
	valid = true, type = "character", name = "character",
}}, "DEATH", "character")
check(e.on_cargo_pod_finished_ascending, {launched_by_rocket = false})
check(e.on_cargo_pod_finished_ascending, {
	launched_by_rocket = true, cargo_pod = {force = {rockets_launched = 10}},
}, "ROCKET", "10 rockets launched")
check(e.on_research_finished, {by_script = true})
check(e.on_research_finished, {research = {
	name = "mining-productivity-4", level = 7, research_unit_count_formula = "L",
	prototype = {localised_name = {"technology-name.mining-productivity"}},
}}, "RESEARCH", "mining-productivity-4 at level 6")
