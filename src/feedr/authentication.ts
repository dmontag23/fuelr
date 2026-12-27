import { z } from "zod";

const feedrClientId = "5kva6s5oi7lma6342v6o9ql9il";
const cookieToken = z.string().regex(/^[A-Za-z0-9._-]+$/);
const refreshToken = z.string().regex(/^\S+$/);

const authenticationResult = z.object({
	AccessToken: cookieToken,
	IdToken: cookieToken,
	RefreshToken: refreshToken.optional(),
	ExpiresIn: z.int().positive(),
});

export type CognitoTokens = z.infer<typeof authenticationResult>;

const cognitoResponse = z.object({
	__type: z.string().optional(),
	ChallengeName: z.string().optional(),
	AuthenticationResult: authenticationResult.optional(),
});

const storedSession = z.object({
	accessToken: cookieToken,
	idToken: cookieToken,
	refreshToken,
	expiresAt: z.int().positive(),
});

export type FeedrSession = z.infer<typeof storedSession>;

export function readFeedrSession(decryptedSession: string) {
	return storedSession.parse(JSON.parse(decryptedSession));
}

type CognitoRequest =
	| {
			operation: "InitiateAuth";
			parameters: {
				AuthFlow: "USER_PASSWORD_AUTH";
				AuthParameters: { USERNAME: string; PASSWORD: string };
			};
	  }
	| {
			operation: "GetTokensFromRefreshToken";
			parameters: { RefreshToken: string };
	  };

async function requestTokens(request: CognitoRequest) {
	const requestedAt = Date.now();
	const response = await fetch("https://cognito-idp.eu-west-1.amazonaws.com/", {
		method: "POST",
		headers: {
			"Content-Type": "application/x-amz-json-1.1",
			"X-Amz-Target": `AWSCognitoIdentityProviderService.${request.operation}`,
		},
		redirect: "error",
		signal: AbortSignal.timeout(10_000),
		body: JSON.stringify({ ClientId: feedrClientId, ...request.parameters }),
	});
	const body = cognitoResponse.parse(await response.json());

	if (!response.ok) {
		const errorType = body.__type?.split("#").at(-1);
		if (
			response.status === 400 &&
			(errorType === "NotAuthorizedException" ||
				errorType === "UserNotFoundException" ||
				errorType === "RefreshTokenReuseException")
		) {
			return "rejected";
		}
		throw new Error("Feedr sign-in is unavailable.");
	}
	if (body.ChallengeName) return "additional-step";
	const tokens = body.AuthenticationResult;
	// Cognito returns a new refresh token only when rotation is enabled.
	const nextRefreshToken =
		tokens?.RefreshToken ??
		(request.operation === "GetTokensFromRefreshToken"
			? request.parameters.RefreshToken
			: undefined);
	if (!tokens || !nextRefreshToken)
		throw new Error("Incomplete Feedr session.");
	return {
		accessToken: tokens.AccessToken,
		idToken: tokens.IdToken,
		refreshToken: nextRefreshToken,
		expiresAt: requestedAt + tokens.ExpiresIn * 1000,
	} satisfies FeedrSession;
}

export function signInWithPassword(email: string, password: string) {
	return requestTokens({
		operation: "InitiateAuth",
		parameters: {
			AuthFlow: "USER_PASSWORD_AUTH",
			AuthParameters: { USERNAME: email, PASSWORD: password },
		},
	});
}

export function refreshFeedrSession(session: FeedrSession) {
	return requestTokens({
		operation: "GetTokensFromRefreshToken",
		parameters: { RefreshToken: session.refreshToken },
	});
}
