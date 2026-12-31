import {chat} from "./chat.js";
import {instance} from "./instance.js";
import {join} from "./join.js";
import {host} from "./host.js";
import {leave} from "./leave.js";
import {autosave} from "./autosave.js";
import {kick} from "./kick.js";
import {death} from "./death.js";
import {achievement} from "./achievement.js";
import {rocket} from "./rocket.js";
import {research} from "./research.js";
import {transfer} from "./transfer.js";
import {reconnect} from "./reconnect.js";

// Registration order is also settings, editor and validation order.
export const definitions = [
	chat, instance, join, host, leave, autosave, kick, death,
	achievement, rocket, research, transfer, reconnect,
] as const;
