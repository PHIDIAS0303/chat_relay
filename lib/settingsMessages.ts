import type {IUser, MessageRequest} from "@clusterio/lib";
import {Type, type Static} from "@sinclair/typebox";

const Values = Type.Record(Type.String(), Type.Union([Type.String(), Type.Boolean(), Type.Null()]));
const Stored = {jsonSchema: Values, fromJSON: (values: Static<typeof Values>) => values};
const Route = Type.Object({instanceId: Type.Integer(), expected: Values}, {additionalProperties: false});
export type ReviewedRoute = Static<typeof Route>;
type Payload = Static<typeof ControllerSettingsSaveRequest.jsonSchema>;

// The controller compares the reviewed values and stages the complete controller batch
// synchronously. A stale review cannot overwrite a concurrent edit between two network requests.
export class ControllerSettingsSaveRequest {
	declare ["constructor"]: typeof ControllerSettingsSaveRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: IUser, message?: MessageRequest) {
		user.checkPermission("core.controller.get_config");
		user.checkPermission("core.controller.update_config");
		const data = message?.data;
		if (data && typeof data === "object" && "routes" in data && data.routes !== undefined) {
			user.checkPermission("core.instance.get_config");
		}
	}

	constructor(
		public fields: Payload["fields"],
		public expected: Payload["expected"],
		public eventReview?: Payload["eventReview"],
		public routes?: ReviewedRoute[],
	) {}

	static jsonSchema = Type.Object({
		eventReview: Type.Optional(Type.Object({
			key: Type.String({maxLength: 129}), fingerprint: Type.String({pattern: "^[a-f0-9]{64}$"}),
		}, {additionalProperties: false})),
		fields: Type.Record(Type.String(), Type.Union([Type.String(), Type.Record(Type.String(), Type.Unknown())])),
		expected: Values,
		routes: Type.Optional(Type.Array(Route)),
	}, {additionalProperties: false});

	static fromJSON(json: Payload) {
		return new this(json.fields, json.expected, json.eventReview, json.routes);
	}

	static Response = Stored;
}

/** An instance editor needs no controller configuration permissions. */
export class InstanceSettingsSaveRequest {
	declare ["constructor"]: typeof InstanceSettingsSaveRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: IUser) {
		user.checkPermission("core.instance.get_config");
		user.checkPermission("core.instance.update_config");
	}

	constructor(
		public instanceId: number,
		public fields: Record<string, string>,
		public expected: ReviewedRoute["expected"],
	) {}

	static jsonSchema = Type.Object({
		...Route.properties, fields: Type.Record(Type.String(), Type.String(), {minProperties: 1}),
	}, {additionalProperties: false});

	static fromJSON(json: Static<typeof this.jsonSchema>) {
		return new this(json.instanceId, json.fields, json.expected);
	}

	static Response = Stored;
}
