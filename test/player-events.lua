-- Run from the project root with Lua. Exercise the same handlers Clusterio loads into a patched save.
local sent = {}
package.preload["modules/clusterio/api"] = function()
	return { send_json = function(channel, payload)
		assert(channel == "chat_relay")
		table.insert(sent, payload)
	end }
end
defines = { events = { on_player_died = 1, on_achievement_gained = 2 } }
local players = { { name = "Ada" }, { name = "Bob", valid = true } }
game = { get_player = function(index) return players[index] end }

local events = dofile("module/events.lua").events
events[1]({ player_index = 1, cause = { valid = true, name = "big-biter", type = "unit" } })
events[1]({ player_index = 1, cause = { valid = false } })
events[1]({ player_index = 1 })
events[1]({ player_index = 1, cause = { valid = true, type = "character", player = players[2] } })
events[1]({ player_index = 3 })
assert(#sent == 4 and sent[1].kind == "DEATH" and sent[1].cause == "big-biter")
assert(not sent[2].cause and not sent[3].cause and sent[4].killer == "Bob")

for player = 1, 2 do
	events[2]({ player_index = player, achievement = { name = "getting-on-track" } })
end
assert(#sent == 6 and sent[5].kind == "ACHIEVEMENT" and sent[5].achievement == "getting-on-track")
assert(sent[5].player == "Ada" and sent[6].player == "Bob")
defines.events.on_achievement_gained = nil
assert(dofile("module/events.lua").events[1])
