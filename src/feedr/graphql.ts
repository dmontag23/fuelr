import { z } from "zod";
import {
	type FeedrSession,
	readFeedrSession,
	refreshFeedrSession,
} from "./authentication.ts";

const operationResponse = z.object({
	data: z.record(z.string(), z.unknown()).nullish(),
	errors: z
		.array(
			z.object({
				extensions: z.object({ code: z.string().optional() }).optional(),
				path: z.array(z.union([z.string(), z.int()])).optional(),
			}),
		)
		.optional(),
});

export class FeedrPaymentRequired extends Error {}

interface FeedrOperation {
	operationName: string;
	query: string;
	variables: Record<string, unknown>;
}

// Only reads may renew a session and repeat a request. Feedr may have
// accepted a purchase even if the reply never reaches fuelr.
export async function fetchFeedrOperation(
	session: FeedrSession,
	operation: FeedrOperation,
) {
	const response = await fetch("https://feedr.co/api/graphql", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `cognitoIdTokenProd=${session.idToken}; cognitoAccessTokenProd=${session.accessToken}`,
		},
		body: JSON.stringify(operation),
		redirect: "error",
		signal: AbortSignal.timeout(10_000),
	});
	if (response.status === 401) return "unauthenticated";
	if (response.status === 402) throw new FeedrPaymentRequired();
	if (!response.ok) throw new Error("Feedr request failed.");
	const result = operationResponse.parse(await response.json());
	if (
		result.errors?.some((error) => error.extensions?.code === "UNAUTHENTICATED")
	)
		return "unauthenticated";
	return result;
}

export async function fetchFeedrQuery(
	session: FeedrSession,
	operation: FeedrOperation,
) {
	const result = await fetchFeedrOperation(session, operation);
	if (result === "unauthenticated") return result;
	const { data, errors } = result;
	if (!data?.me) throw new Error("Feedr did not confirm the account.");
	return { me: data.me, errors };
}

export async function readWithFeedrSession<T>(
	storedSession: string,
	saveFeedrSession: (session: string) => Promise<void>,
	read: (session: FeedrSession) => Promise<T | "unauthenticated">,
): Promise<T | "session-expired"> {
	const session = readFeedrSession(storedSession);
	if (session.expiresAt > Date.now() + 30_000) {
		const result = await read(session);
		if (result !== "unauthenticated") return result;
	}
	const renewedSession = await refreshFeedrSession(session);
	if (typeof renewedSession === "string") return "session-expired";
	// Save a rotated token before another request can fail and lose it.
	await saveFeedrSession(JSON.stringify(renewedSession));
	const result = await read(renewedSession);
	return result === "unauthenticated" ? "session-expired" : result;
}
