export class ControllerConfigGetRequest {}
export class InstanceConfigGetRequest {
	constructor(id) { this.id = id; }
}
export class ControllerConfigSetRequest {
	constructor(fields) { this.fields = fields; }
}
export class InstanceConfigSetRequest {
	constructor(id, fields) { this.id = id; this.fields = fields; }
}
export class ValidationError extends Error {}
export class InstanceSendRconRequest { constructor(command) { this.command = command; } }
export const logger = {error(message) { window.commandError = message; }};
