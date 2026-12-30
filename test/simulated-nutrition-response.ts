import type OpenAI from "openai";

export function nutritionResponse(estimates: readonly unknown[]) {
	return Response.json({
		id: "resp_estimates",
		object: "response",
		status: "completed",
		output: [
			{
				type: "message",
				role: "assistant",
				id: "msg_nutrition",
				status: "completed",
				content: [
					{
						type: "output_text",
						annotations: [],
						text: JSON.stringify({ estimates }),
					},
				],
			},
		],
	} satisfies Pick<
		OpenAI.Responses.Response,
		"id" | "object" | "status" | "output"
	>);
}
