import { webApi } from "@slack/bolt";
import type { ModalView } from "@slack/types";

export async function updateDialog(
	client: webApi.WebClient,
	viewId: string,
	hash: string | undefined,
	view: ModalView,
) {
	try {
		await client.views.update({ view_id: viewId, ...(hash && { hash }), view });
		return true;
	} catch (error) {
		// The user can close the dialog or change pages before Slack applies this update.
		if (
			!(error instanceof webApi.WebAPIPlatformError) ||
			(error.data.error !== "not_found" && error.data.error !== "hash_conflict")
		)
			throw error;
		return false;
	}
}

export function parseSlackJson(value: string | undefined): unknown {
	try {
		return value && JSON.parse(value);
	} catch {
		return undefined;
	}
}
