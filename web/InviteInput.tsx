import {useEffect, useState, type ReactNode} from "react";
import {Input, Space, Spin, Typography} from "antd";
import type {Lookup} from "../lib/lookups.js";
import type {InviteCheckResult} from "../index.js";
import {cleanInviteInput, inviteUrl, parseInviteSetting} from "../lib/invites.js";
import {useLookups} from "./DiscordLookupContext.js";
import {useLookup} from "./SelectById.js";
import {ServerBadge} from "./ServerSelect.js";

const {Text} = Typography;

/**
 * What a field is asked about: its text once the field is left, not every key typed into it.
 * A text the field is given while it is not being typed in, such as the saved one, counts at
 * once. Enter leaves the field.
 */
function useSettled(value: string) {
	const [focused, setFocused] = useState(false);
	const [settled, setSettled] = useState(value);

	useEffect(() => {
		if (!focused) {
			setSettled(value);
		}
	}, [focused, value]);

	return {
		settled,
		/**
		 * The field holds what it was last left with. Clicking into it changes nothing: what
		 * is shown beside it stays until the text is edited.
		 */
		current: settled === value,
		field: {
			onFocus: () => setFocused(true),
			onBlur: () => setFocused(false),
			onPressEnter: (event: {currentTarget: {blur(): void}}) => event.currentTarget.blur(),
		},
	};
}

/** What a field shows beside it, and whether its box is marked as wrong. */
interface FieldStatus {
	readonly error: boolean;
	readonly beside: ReactNode;
}

const NOTHING: FieldStatus = {error: false, beside: null};

/** A refusal: a word or two in red, with the whole reason for whoever hovers. */
function refusal(brief: string, problems: readonly string[] = []): FieldStatus {
	return {
		error: true,
		beside: <Text type="danger" title={problems.join("; ") || undefined}>{brief}</Text>,
	};
}

function fieldStatus(invalid: boolean, current: boolean, own: Lookup<InviteCheckResult> | undefined): FieldStatus {
	if (!current) { return NOTHING; }
	if (invalid) { return refusal("invalid"); }
	if (own?.state === "asking") { return {error: false, beside: <Spin size="small" />}; }
	if (own?.state !== "answered" || own.result.verdict === "unchecked") { return NOTHING; }
	if (own.result.verdict === "refused") { return refusal(own.result.brief ?? "invalid", own.result.problems); }
	return {error: false, beside: <InviteLine result={own.result} />};
}

const DAY_MS = 24 * 60 * 60 * 1000;

export interface InviteFieldProps {
	/** The id of the text field, for its label. */
	id?: string;
	value: string | null;
	onChange: (value: string | null) => void;
	disabled?: boolean;
}

/**
 * When the link stops working, for one that does. Soon is a warning: the link is printed to
 * every player who joins.
 */
function Expiry({expiresAt}: {expiresAt: string | null}) {
	const at = expiresAt === null ? null : new Date(expiresAt);

	if (at === null || Number.isNaN(at.getTime())) {
		return null;
	}

	const when = at.toLocaleString(undefined, {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"});

	return <Text
		type={at.getTime() - Date.now() < 7 * DAY_MS ? "warning" : "secondary"}
		title="The link is printed to every player who joins: use an invite that never expires"
	>
		expires {when}
	</Text>;
}

function InviteLine({result}: {result: InviteCheckResult}) {
	if (!result.place) {
		return null;
	}

	// How many are there is for whoever hovers: it would not fit on the line.
	const counts = [
		result.members === null ? null : `${result.members.toLocaleString()} members`,
		result.online === null ? null : `${result.online.toLocaleString()} online`,
	].filter(Boolean).join(", ");

	return <Space size={6} align="center" wrap>
		<span title={counts || undefined}><ServerBadge place={result.place} /></span>
		<Expiry expiresAt={result.expiresAt} />
	</Space>;
}

/**
 * The invite code field, which says on the same line where the invite leads and, for one that
 * expires, when it stops working, or in a word why it cannot be used. The invite is looked up
 * once the field is left.
 */
export function InviteField({id, value, onChange, disabled}: InviteFieldProps) {
	const {invites} = useLookups();

	const text = value ?? "";
	const setting = parseInviteSetting(text);
	const {settled, current, field} = useSettled(text);
	const left = parseInviteSetting(settled);

	const own = useLookup(invites, left.kind === "invite" ? left.code : null);
	const url = current && setting.kind === "invite" ? inviteUrl(setting.code) : null;
	const status = fieldStatus(
		setting.kind === "invalid", current, setting.kind === "invite" ? own : undefined,
	);

	return <div className="cr-invite-field">
		<Input
			id={id}
			className="cr-invite"
			addonBefore="discord.gg/"
			value={text}
			status={status.error ? "error" : undefined}
			placeholder="invite code"
			disabled={disabled}
			onChange={(event) => {
				// The field holds the code: a whole link that is pasted is cut down to it.
				const typed = cleanInviteInput(event.target.value);
				onChange(typed === "" ? null : typed);
			}}
			{...field}
		/>
		{status.beside}
		{url && !status.error && <div className="cr-muted">
			Discord: <a href={url} target="_blank" rel="noreferrer">{url}</a>
		</div>}
	</div>;
}
