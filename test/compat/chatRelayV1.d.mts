import type {InstanceRecord} from "@clusterio/controller";

export default function plugin(): {
	chatRelayV1: object;
	finish(instance: InstanceRecord, player: string): unknown;
};
