import type {InstanceRecord} from "@clusterio/controller";

export default function plugin(): {
	chatRelay: {events: {session_ended: object}};
	finish(instance: InstanceRecord, player: string): void;
};
