local api = require("modules/clusterio/api")
local ExpPlayerStatisticsStatus, ExpPlayerStatistics = pcall(require, "modules/exp_player_statistics")

local events = {}
local e = defines.events

if not storage.chat_relay then
	storage.chat_relay = {}
end

for _, v in pairs({'data_check', 'rocket_milestones'}) do
	if not storage.chat_relay[v] then
		storage.chat_relay[v] = {}
	end
end

if storage.chat_relay_rocket_milestones then
	storage.chat_relay.rocket_milestones = table.deepcopy(storage.chat_relay_rocket_milestones)
end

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

--- @param event EventData.on_player_joined_game
events[e.on_player_joined_game] = function(event)
	local player = game.get_player(event.player_index)
	if player then
		api.send_json("chat_relay", {kind = "JOIN", player = player.name, online = #game.connected_players})
	end
	if ExpPlayerStatisticsStatus then
		storage.chat_relay.data_check[player] = {
			MachinesBuilt = ExpPlayerStatistics.get(player, "MachinesBuilt"),
			MachinesRemoved = ExpPlayerStatistics.get(player, "MachinesRemoved"),
		}
	end
end

--- @param event EventData.on_player_left_game
events[e.on_player_left_game] = function(event)
	-- The host handles KICK from the log, which also includes the moderator's reason.
	local reason = reason_names[event.reason]
	if reason == "kicked" or reason == "kicked_and_deleted" then return end
	local player = game.get_player(event.player_index)
	if player then
		local build_score
		if ExpPlayerStatisticsStatus and storage.chat_relay.data_check[player] then
			build_score = ExpPlayerStatistics.get(player, "MachinesBuilt") -
			ExpPlayerStatistics.get(player, "MachinesRemoved") -
			storage.chat_relay.data_check[player].MachinesBuilt +
			storage.chat_relay.data_check[player].MachinesRemoved
			storage.chat_relay.data_check[player] = nil
		end
		local o = {
			['cursor'] = {}
		}
		local t = {
			['main'] = defines.inventory.character_main,
			['trash'] = defines.inventory.character_trash,
			['gun'] = defines.inventory.character_guns,
			['ammo'] = defines.inventory.character_ammo,
			['armor'] = defines.inventory.character_armor
		}
		for k, v in pairs(t) do
			local inv = player.get_inventory(v)
			o[k] = (inv and inv.get_contents()) or {}
		end
		local c = player.cursor_stack
		if c and c.valid_for_read then
			o['cursor']['k'] = c.name
			o['cursor']['v'] = c.count
		end
		api.send_json("chat_relay", {
			kind = "LEAVE", player = player.name, online = #game.connected_players,
			reason = departure[reason] or "left the game", reasonCode = reason,
			build_score = build_score, inventory = helpers.table_to_json(o),
		})
	end
end

--- @param event EventData.on_pre_player_died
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

-- The highest 1, 2 or 5 times a power of ten that a launch count has reached.
local function rocket_milestone(count)
	if count < 1 then return 0 end
	local scale = 1
	while scale * 10 <= count do scale = scale * 10 end
	if count >= 5 * scale then return 5 * scale end
	if count >= 2 * scale then return 2 * scale end
	return scale
end

if e.on_cargo_pod_finished_ascending then
	--- @param event EventData.on_cargo_pod_finished_ascending
	events[e.on_cargo_pod_finished_ascending] = function(event)
		if not event.launched_by_rocket or not event.cargo_pod.valid then return end
		local force = event.cargo_pod.force
		if not force then return end
		local count = force.rockets_launched
		local milestone = rocket_milestone(count)

		-- Overlapping launches can move the total past a milestone before a pod reports it.
		-- Remember the highest one, so that it is announced late rather than never, and only
		-- once even if pods report the same total or a script resets the counter.
		local reached = storage.chat_relay.rocket_milestones
		local previous = reached[force.index]
		if previous and milestone <= previous then return end
		reached[force.index] = milestone
		-- A save without history may have passed its latest milestone long ago.
		if milestone > 0 and (previous or count == milestone) then
			api.send_json("chat_relay", {kind = "ROCKET", count = milestone})
		end
	end

	-- Factorio can reuse a removed force's index.
	--- @param event EventData.on_forces_merged
	events[e.on_forces_merged] = function(event)
		local reached = storage.chat_relay.rocket_milestones
		if reached then reached[event.source_index] = nil end
	end
end

--- @param event EventData.on_research_finished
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

-- Older Factorio versions lack some guarded events in this file. See docs/compatibility.md.
if e.on_achievement_gained then
	--- @param event EventData.on_achievement_gained
	events[e.on_achievement_gained] = function(event)
		local player = game.get_player(event.player_index)
		if not player then return end
		api.send_json("chat_relay", {
			kind = "ACHIEVEMENT", player = player.name, achievement = event.achievement.name,
		})
	end
end

return {events = events}
