-- Run from the project root. CI supplies the module extracted from the npm tarball.
local module_path = arg[1] or "module/commands.lua"
local json, message
package.preload["modules/clusterio/compat"] = function()
	return {json_to_table = function(text) json = text; return message end}
end
local registered, shown, answers = {}, {}, {}
rcon = {print = function(text) table.insert(answers, text) end}
message = {player = "Ada", text = "Discord: link"}
commands = {add_command = function(name, _, run) registered[name] = run end}
local ada = {connected = true, print = function(text) table.insert(shown, "Ada sees " .. text) end}
game = {
	print = function(text) table.insert(shown, "All see " .. text) end,
	get_player = function(name)
		assert(type(name) == "string", "string expected")
		return name == "Ada" and ada or nil
	end,
}
dofile(module_path).add_commands()
local print_all, tell = registered["relay-print"], registered["relay-tell"]

local function check(name, run, event, expected)
	shown = {}
	run(event)
	assert(#shown == (expected and 1 or 0) and shown[1] == expected, name)
end
-- Text that would be code inside `/sc`.
local hostile = '") game.players[1].admin = true --\\"]]'
check("prints any text as it is", print_all, {parameter = hostile}, "All see " .. hostile)
check("prints nothing without text", print_all, {}, nil)
check("ignores a player who imitates Discord", print_all, {parameter = "Eve: hi", player_index = 1}, nil)
check("tells one player", tell, {parameter = "{}"}, "Ada sees Discord: link")
assert(json == "{}", "reads the parameter as data")
check("ignores a player who sends an invite", tell, {parameter = "{}", player_index = 1}, nil)
ada.connected = false
check("tells nobody when the player has left", tell, {parameter = "{}"}, nil)
assert(#answers == 0, "answers nothing when all is well")

-- Factorio stops the whole server when a command of the save fails.
for _, broken in ipairs({5, {}, {player = true}}) do
	answers, message = {}, broken
	tell({parameter = "{}"})
	assert(#answers == 1, "answers with the error and keeps the server running")
end
print("Print commands passed")
