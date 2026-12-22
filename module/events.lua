local api = require("modules/clusterio/api")
local e = defines.events
local events = {}

-- Only send data. The host validates it and formats Discord messages and previews.
local departure = {
	dropped = "was dropped from the game",
	reconnect = "is reconnecting",
	wrong_input = "disconnected due to invalid input",
	desync_limit_reached = "reached the desync limit",
	cannot_keep_up = "cannot keep up",
	afk = "was afk",
	banned = "was banned",
	switching_servers = "is switching servers",
}
local reason_names = {}
for name, reason in pairs(defines.disconnect_reason or {}) do
	reason_names[reason] = name
end

events[e.on_player_joined_game] = function(event)
	local player = game.get_player(event.player_index)
	if player then
		api.send_json("chat_relay", {kind = "JOIN", player = player.name, online = #game.connected_players})
	end
end

events[e.on_player_left_game] = function(event)
	-- The host handles KICK from the log, which also includes the moderator's reason.
	local reason = reason_names[event.reason]
	if reason == "kicked" or reason == "kicked_and_deleted" then return end
	local player = game.get_player(event.player_index)
	if player then
		api.send_json("chat_relay", {
			kind = "LEAVE", player = player.name, online = #game.connected_players,
			reason = departure[reason] or "left the game",
		})
	end
end

events[e.on_pre_player_died] = function(event)
	local player = game.get_player(event.player_index)
	if not player then return end
	local data = {kind = "DEATH", player = player.name}
	local cause = event.cause
	if cause and cause.valid then
		local killer = cause.type == "character" and cause.player
		if killer and killer.valid then
			data.killer = killer.name
		else
			data.cause = cause.name
		end
	end
	api.send_json("chat_relay", data)
end

-- Announce 1, 2 and 5 in each power of ten.
local function rocket_milestone(count)
	while count > 0 and count % 10 == 0 do count = count / 10 end
	return count == 1 or count == 2 or count == 5
end

if e.on_cargo_pod_finished_ascending then
	events[e.on_cargo_pod_finished_ascending] = function(event)
		if not event.launched_by_rocket or not event.cargo_pod.valid then return end
		local force = event.cargo_pod.force
		if not force then return end
		local count = force.rockets_launched
		if not rocket_milestone(count) then return end

		-- Pods can report the same total and scripts can reset a force's counter.
		storage.chat_relay_rockets = storage.chat_relay_rockets or {}
		local history = storage.chat_relay_rockets
		local seen = history[force.index] or {}
		if seen[count] then return end
		seen[count] = true
		history[force.index] = seen
		api.send_json("chat_relay", {kind = "ROCKET", count = count})
	end

	-- Factorio can reuse a removed force's index.
	events[e.on_forces_merged] = function(event)
		local history = storage.chat_relay_rockets
		if history then history[event.source_index] = nil end
	end
end

events[e.on_research_finished] = function(event)
	if event.by_script then return end
	local research = event.research
	local data = {kind = "RESEARCH", technology = research.name}
	if research.research_unit_count_formula then
		-- Factorio advances to the next level only when more levels remain.
		data.level = research.researched and research.level or research.level - 1
	end
	api.send_json("chat_relay", data)
end

if e.on_achievement_gained then
	events[e.on_achievement_gained] = function(event)
		local player = game.get_player(event.player_index)
		if not player then return end
		api.send_json("chat_relay", {
			kind = "ACHIEVEMENT", player = player.name, achievement = event.achievement.name,
		})
	end
end

return {events = events}
