import { z } from "zod";
import { allergyCodes } from "#src/lunch/restrictions.ts";

export const vendorFoodLabels = z.object({
	// Only "none" is an explicit declaration. An empty list means the vendor gave no information.
	allergens: z
		.array(z.enum([...allergyCodes, "none"]))
		.nullish()
		.transform((labels) =>
			labels?.length ? labels.filter((code) => code !== "none") : undefined,
		)
		.catch(undefined),
	dietaries: z
		.array(z.string().trim().min(1))
		.nullish()
		.transform((labels) => labels ?? undefined)
		.catch(undefined),
});
