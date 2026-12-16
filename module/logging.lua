local api = require("modules/clusterio/api")
local Feature = require("modules/features")
local feature, config = Feature.register("extra_logging", {
	player_join = true, -- Enable event player join log
	player_left = true, -- Enable event player left log
	player_died = true, -- Enable event player died log
	rocket_launched = true, -- Enable event rocket launched log
	research_finished = true, -- Enable event research finished log
	achievement_gained = true, -- Enable event achievement gained log
    rocket_launch_display_rate = 500, -- After the first few launches, log every this many rockets
})

local format_string = string.format

--- Rocket counts which are always logged
local rocket_launch_display = {
    [1] = true,
    [2] = true,
    [5] = true,
    [10] = true,
    [20] = true,
    [50] = true,
    [100] = true,
    [200] = true,
}

local ddr = defines.disconnect_reason

local disconnect_reason = {
    [ddr.quit] = "left the game",
    [ddr.dropped] = "was dropped from the game",
    [ddr.reconnect] = "is reconnecting",
    [ddr.wrong_input] = "was having a wrong input",
    [ddr.desync_limit_reached] = "had desync limit reached",
    [ddr.cannot_keep_up] = "cannot keep up",
    [ddr.afk] = "was afk",
    [ddr.kicked] = "was kicked",
    [ddr.kicked_and_deleted] = "was kicked and deleted",
    [ddr.banned] = "was banned",
    [ddr.switching_servers] = "is switching servers",
}

--- @class ChatRelay.ApiJsonData
--- @field line string?
--- @field player string? Used by EventData.on_pre_player_died
--- @field killer string? Used by EventData.on_pre_player_died
--- @field cause string? Used by EventData.on_pre_player_died
--- @field achievement string? Used by EventData.on_achievement_gained

--- @param kind string
--- @param data ChatRelay.ApiJsonData?
local function api_json(kind, data)
	local pkg = {
		kind = kind,
	}

	for _, v in pairs({'line', 'player', 'killer', 'cause', 'achievement'}) do
		if data[v] then pkg[v] = data[v] end
	end

	api.send_json(
		"chat_relay",
		pkg
	)
end

--- @param event EventData.on_player_joined_game
local function on_player_joined_game(event)
	if not config.player_join then return end

    local player = assert(game.get_player(event.player_index))
	api_json(
		"JOIN",
		{
			line = format_string(
				"`%s` joined the game (%d)",
				player.name,
				#game.connected_players,
			),
		}
	)
end

--- @param event EventData.on_player_left_game
local function on_player_left_game(event)
	if not config.player_left then return end

    local player = assert(game.get_player(event.player_index))
	api_json(
		"LEAVE",
		{
			line = format_string(
				"`%s` %s (%d)",
				player.name,
				disconnect_reason[event.reason],
				#game.connected_players,
			),
		}
	)
end

--- @param event EventData.on_pre_player_died
local function on_pre_player_died(event)
	if not config.player_died then return end

    local player = assert(game.get_player(event.player_index))
    local cause = event.cause

    if cause then
        if cause.type == "character" then
			api_json(
				"DEATH",
				{
					line = format_string(
						":skull: %s died because of %s",
						player.name,
						assert(cause.player).name,
					),
					player = player.name,
					killer = assert(cause.player).name,
				}
			)
        else
			api_json(
				"DEATH",
				{
					line = format_string(
						":skull: %s died because of %s",
						player.name,
						cause.name
					),
					player = player.name,
					cause = cause.name,
				}
			)
        end

    else
		api_json(
			"DEATH",
			{
				line = format_string(
					":skull: %s died because of unknown reason",
					player.name
				),
				player = player.name,
				cause = cause.name,
			}
		)
    end	
end

--- @param event EventData.on_cargo_pod_finished_ascending
local function on_cargo_pod_finished_ascending(event)
	if not config.rocket_launched then return end
    
    if not event.launched_by_rocket then return end

	local force = event.cargo_pod.force --[[@as LuaForce]]
	local rockets = force.rockets_launched

	if (rockets >= config.rocket_launch_display_rate
	and rockets % config.rocket_launch_display_rate == 0)
	or rocket_launch_display[rockets] then
		api_json(
			"ROCKET",
			{
				line = format_string(
					"%d rockets launched",
					rockets
				),
			}
		)
	end
end

--- @param event EventData.on_research_finished
local function on_research_finished(event)
	if not config.research_finished then return end

    if event.by_script then return end
	
    if event.research.research_unit_count_formula then
		api_json(
			"RESEARCH",
			{
				line = format_string(
					"%s at level %d has been researched",
					event.research.prototype.localised_name,
					event.research.level - 1
				),
			}
		)
    else
		api_json(
			"RESEARCH",
			{
				line = format_string(
					"%s has been researched",
					event.research.prototype.localised_name
				),
			}
		)
    end
end

--- @param event EventData.on_achievement_gained
local function on_achievement_gained(event)
	if not config.achievement_gained then return end

    local player = assert(game.get_player(event.player_index))

	api_json(
		"ACHIEVEMENT",
		{
			line = format_string(
				"`%s` %s",
				player.name,
				event.achievement.name
			),
			player = player.name,
			achievement = event.achievement.name,
		}
	)
end

local e = defines.events

return feature:guard{
    events = {
		[e.on_player_joined_game] = on_player_joined_game,
		[e.on_player_left_game] = on_player_left_game,
		[e.on_pre_player_died] = on_pre_player_died,
		[e.on_cargo_pod_finished_ascending] = on_cargo_pod_finished_ascending,
		[e.on_research_finished] = on_research_finished,
		[e.on_achievement_gained] = on_achievement_gained,
	},
}
