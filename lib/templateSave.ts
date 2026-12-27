import type {IUser} from "@clusterio/lib";
import {Type, type Static} from "@sinclair/typebox";

type Payload = Static<typeof TemplateSaveRequest.jsonSchema>;

// The controller compares the reviewed values and stages the complete controller batch
// synchronously. A stale review cannot overwrite a concurrent edit between two network requests.
export class TemplateSaveRequest {
	declare ["constructor"]: typeof TemplateSaveRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: IUser) {
		user.checkPermission("core.controller.get_config");
		user.checkPermission("core.controller.update_config");
	}

	constructor(
		public fields: Payload["fields"],
		public expected: Payload["expected"],
		public eventReview?: Payload["eventReview"],
	) {}

	static jsonSchema = Type.Object({
		eventReview: Type.Optional(Type.Object({
			key: Type.String({maxLength: 129}), fingerprint: Type.String({pattern: "^[a-f0-9]{64}$"}),
		}, {additionalProperties: false})),
		fields: Type.Record(Type.String(), Type.Union([Type.String(), Type.Record(Type.String(), Type.Unknown())])),
		expected: Type.Record(Type.String(), Type.Union([Type.String(), Type.Boolean(), Type.Null()])),
	}, {additionalProperties: false});

	static fromJSON(json: Payload) {
		return new this(json.fields, json.expected, json.eventReview);
	}

	static Response = {
		jsonSchema: Type.Union([Type.String(), Type.Null()]),
		fromJSON: (result: string | null) => result,
	};
}
