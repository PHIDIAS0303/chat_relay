local api = require("modules/clusterio/api")
local relay = { events = {} }

relay.events[defines.events.on_player_died] = function(event)
	local player = game.get_player(event.player_index)
	if not player then return end

	local cause = event.cause
	local data = { kind = "DEATH", player = player.name }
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

-- Older versions without this event can still report deaths.
if defines.events.on_achievement_gained then
	relay.events[defines.events.on_achievement_gained] = function(event)
		local player = game.get_player(event.player_index)
		if not player then return end
		api.send_json("chat_relay", {
			kind = "ACHIEVEMENT",
			player = player.name,
			achievement = event.achievement.name,
		})
	end
end

return relay
