local event_handler = require("event_handler")

--- @type fun(lib: { on_init: fun(), on_load: fun(), events: { [defines.events]: fun(event: EventData) } })
local add = event_handler.add_lib

add(require("modules/logging"))
