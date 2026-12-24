local compat = require("modules/clusterio/compat")

-- Text from Discord arrives as the parameter of a command, so Factorio never reads it as Lua code.
-- A player could use these commands to imitate Discord, so only the server may.
local function from_server(run)
	return function(event)
		if event.player_index or not event.parameter then return end
		-- Factorio stops the whole server when a command of the save fails. The host logs this answer.
		local ok, problem = pcall(run, event.parameter)
		if not ok then rcon.print(problem) end
	end
end

local function add_commands()
	commands.add_command("relay-print", "Shows a Discord message. Only for the server.", from_server(function(text)
		game.print(text)
	end))
	commands.add_command("relay-tell", "Shows a line to one player. Only for the server.", from_server(function(json)
		local message = compat.json_to_table(json)
		if not message then return end
		local player = game.get_player(message.player)
		if player and player.connected then player.print(message.text) end
	end))
end

return {add_commands = add_commands}
