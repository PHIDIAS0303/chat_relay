local api = require("modules/clusterio/api")
local format_string = string.format

local e = defines.events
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

--- @param event EventData.on_pre_player_died
local function on_pre_player_died(event)
    local player = assert(game.get_player(event.player_index))
    local cause = event.cause
	local data = {
		kind = "DEATH",
		player = player.name
	}

    if cause then
        if cause.type == "character" then
			data.killer = assert(cause.player).name
			data.line = format_string(
				":skull: %s died because of %s",
				player.name,
				assert(cause.player).name,
			)
        else
			data.cause = cause.name
			data.line = format_string(
				":skull: %s died because of %s",
				player.name,
				cause.name,
			)
        end

    else
		data.cause = "unknown reason"
		data.line = format_string(
			":skull: %s died because of unknown reason",
			player.name
		)
    end

	api.send_json("chat_relay", data)
end

--- @param event EventData.on_player_joined_game
local function on_player_joined_game(event)
    local player = assert(game.get_player(event.player_index))
	api.send_json("chat_relay", {
		kind = "JOIN",
		line = format_string(
			"`%s` joined the game (%d)",
			player.name,
			#game.connected_players,
		)
	})
end

--- @param event EventData.on_player_left_game
local function on_player_left_game(event)
    local player = assert(game.get_player(event.player_index))
	api.send_json("chat_relay", {
		kind = "LEAVE",
		line = format_string(
			"`%s` %s (%d)",
			player.name,
			disconnect_reason[event.reason],
			#game.connected_players,
		)
	})
end

-- Older versions without this event can still report deaths.
--- @param event EventData.on_achievement_gained
local function on_achievement_gained(event)
    local player = assert(game.get_player(event.player_index))
	api.send_json("chat_relay", {
		kind = "ACHIEVEMENT",
		player = player.name,
		achievement = event.achievement.name,
		line = format_string(
			"`%s` %s",
			player.name,
			event.achievement.name,
		)
	})
end

return {
	events = {
		[e.on_pre_player_died] = on_pre_player_died,
		[e.on_player_joined_game] = on_player_joined_game,
		[e.on_player_left_game] = on_player_left_game,
	}
}
