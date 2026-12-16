--- @diagnostic disable: global-in-non-module

-- Access using `/sc chat_relay.features.foo()`
chat_relay = {
    features = require("modules/features"),
}
