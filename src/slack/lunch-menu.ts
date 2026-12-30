import type {
	ActionsBlock,
	AlertBlock,
	Button,
	HeaderBlock,
	LayoutBlock,
	ModalView,
	SectionBlock,
	StaticSelect,
} from "@slack/types";
import { z } from "zod";
import {
	type LunchMenu,
	type MenuCategory,
	type MenuChoice,
	type MenuItem,
	type MenuRequest,
	menuCategories,
	type VendorMenu,
} from "#src/lunch/menu.ts";
import {
	hasInconsistentCalories,
	type Nutrient,
	nutrients,
} from "#src/lunch/nutrition.ts";
import type { NutritionGoal } from "#src/lunch/plan.ts";
import {
	type FeedrProfile,
	foodConflicts,
	menuItemConflicts,
	missingProfileSettings,
} from "#src/lunch/restrictions.ts";
import {
	foodLabelName,
	menuExclusion,
	menuItemExclusionReason,
	profileSettingNames,
} from "./food-labels.ts";
import {
	boldText,
	formatDeliveryDate,
	formatDeliveryWindow,
	formatPrice,
	optionList,
	plainTextSections,
	planContext,
	richTextBlock,
} from "./format.ts";
import {
	estimateLegend,
	estimatesUnavailableMessage,
	formatNutrition,
	goalFigures,
	type lunchNutritionTitle,
	nutritionLabelWarning,
} from "./nutrition.ts";

interface MenuGoals {
	goalNutrients?: readonly Nutrient[];
}
export type MenuForDisplay = LunchMenu &
	MenuGoals & { estimatesUnavailable?: boolean };

export const fullMenuAction = "full_menu";
export const itemNutritionAction = "menu_item_nutrition";
export const menuNavigation = z.object({
	vendorIndex: z.int().nonnegative(),
	category: z.enum(menuCategories),
	page: z.int().nonnegative(),
	itemIndex: z.int().nonnegative().optional(),
	showNutrition: z.boolean().optional(),
});
type MenuLocation = z.infer<typeof menuNavigation>;
const categoryLabels = {
	main: "Mains",
	side: "Sides",
	drink: "Drinks",
} satisfies Record<MenuCategory, string>;
const itemsPerPage = 10;

function profileNotice(profile: FeedrProfile) {
	const missing = missingProfileSettings(profile);
	return missing
		? [
				planContext(
					`fuelr couldn’t check ${profileSettingNames[missing]} on Feedr. Reopen Full menu to try again.`,
				),
			]
		: [];
}

function menuButton(
	actionId: string,
	label: string,
	value: MenuLocation | (MenuRequest & MenuGoals),
) {
	return {
		type: "button",
		action_id: actionId,
		text: { type: "plain_text", text: label },
		value: JSON.stringify(value),
	} satisfies Button;
}

export function fullMenuButton(
	officeId: string,
	feedrMenuDate: Temporal.Instant,
	goals?: readonly NutritionGoal[],
): ActionsBlock {
	return {
		type: "actions",
		elements: [
			menuButton(fullMenuAction, "Full menu", {
				officeId,
				feedrMenuDate: feedrMenuDate.toString({ fractionalSecondDigits: 3 }),
				goalNutrients: goals?.length
					? goals.map(({ nutrient }) => nutrient)
					: undefined,
			}),
		],
	};
}

export function menuMessage(
	message: string,
	title:
		| "Full menu"
		| "Item details"
		| typeof lunchNutritionTitle = "Full menu",
): ModalView {
	return {
		type: "modal",
		title: { type: "plain_text", text: title },
		close: {
			type: "plain_text",
			text: title === "Item details" ? "Back to menu" : "Back to lunch",
		},
		blocks: [planContext(message)],
	};
}

function vendorLabel(vendor: VendorMenu, limit = Infinity) {
	const delivery = formatDeliveryWindow(
		vendor.deliveryStart,
		vendor.deliveryEnd,
	);
	const maxName = limit - delivery.length - 3;
	const name =
		vendor.vendorName.length > maxName
			? `${vendor.vendorName.slice(0, maxName - 1)}…`
			: vendor.vendorName;
	return `${name} · ${delivery}`;
}

function vendorPicker(
	vendors: readonly VendorMenu[],
	location: MenuLocation,
): StaticSelect {
	const options = vendors.map((vendor, vendorIndex) => ({
		text: {
			type: "plain_text" as const,
			text: vendorLabel(vendor, 75),
		},
		value: JSON.stringify({
			vendorIndex,
			category: location.category,
			page: 0,
			showNutrition: location.showNutrition,
		} satisfies MenuLocation),
	}));
	const picker = {
		type: "static_select",
		action_id: "menu_vendor",
		placeholder: { type: "plain_text", text: "Choose a vendor" },
		initial_option: options[location.vendorIndex],
	} satisfies StaticSelect;
	if (options.length <= 100) return { ...picker, options };
	// Slack limits each group of vendors to 100 choices.
	const vendorGroups = [];
	for (let start = 0; start < options.length; start += 100) {
		const choices = options.slice(start, start + 100);
		vendorGroups.push({
			label: {
				type: "plain_text" as const,
				text: `Vendors ${start + 1}–${start + choices.length}`,
			},
			options: choices,
		});
	}
	return { ...picker, option_groups: vendorGroups };
}

function categoryPicker(
	vendor: VendorMenu,
	categories: readonly MenuCategory[],
	{ vendorIndex, category: activeCategory, showNutrition }: MenuLocation,
): LayoutBlock {
	const buttons = categories.map((category) => {
		const label = `${categoryLabels[category]} (${vendor.items[category].length})`;
		const selected = category === activeCategory;
		return {
			...menuButton(`menu_${category}`, label, {
				vendorIndex,
				category,
				page: 0,
				showNutrition,
			}),
			style: selected ? "primary" : undefined,
			accessibility_label: selected ? `${label}, selected` : undefined,
		} satisfies Button;
	});
	const options = buttons.map(({ text, value }) => ({ text, value }));
	return {
		type: "layout",
		label: "Menu categories",
		rows: [
			{
				items: [
					{
						// Centered buttons shift sideways when Slack adds its loading spinner.
						horizontal_alignment: "start",
						block: { type: "actions", elements: buttons },
					},
				],
			},
		],
		// Slack only allows a limited set of fallback blocks. A section with
		// a dropdown lets older clients switch categories too.
		fallback: [
			{
				type: "section",
				text: { type: "plain_text", text: "Category" },
				accessory: {
					type: "static_select",
					action_id: "menu_category",
					options,
					initial_option: options[categories.indexOf(activeCategory)],
				},
			},
		],
	};
}

function nutritionButton(
	location: MenuLocation,
	goalNutrients?: readonly Nutrient[],
) {
	if (goalNutrients?.length === nutrients.length) return;
	const label = goalNutrients?.length
		? location.showNutrition
			? "My goals"
			: "All macros"
		: location.showNutrition
			? "Hide nutrition"
			: "Show nutrition";
	return menuButton(
		location.itemIndex === undefined ? "menu_nutrition" : itemNutritionAction,
		label,
		{ ...location, showNutrition: !location.showNutrition },
	);
}

function itemPrice(item: MenuItem) {
	return item.pricePence === undefined
		? "Price unknown"
		: formatPrice(item.pricePence);
}

const stockLabel = {
	"sold-out": "Sold out",
	"in-stock": "In stock",
	unknown: "Stock unknown",
} satisfies Record<MenuItem["stock"], string>;

function categoryExclusionNotice(
	category: MenuCategory,
	exclusionReasons: readonly (string | undefined)[],
): AlertBlock | undefined {
	const [sharedReason] = exclusionReasons;
	if (
		!sharedReason ||
		exclusionReasons.length < 2 ||
		!exclusionReasons.every((reason) => reason === sharedReason)
	)
		return;
	const categoryName = categoryLabels[category].toLowerCase();
	const text = `All ${exclusionReasons.length} ${categoryName} excluded from draft orders\n${sharedReason}`;
	// Slack limits alerts to 200 characters. Keep longer explanations on the dishes.
	if (text.length <= 200)
		return { type: "alert", level: "info", text: { type: "plain_text", text } };
}

function menuNutrition(
	figures: MenuChoice["nutritionPerServing"],
	displayNutrients: readonly Nutrient[],
	showAll: boolean,
) {
	const summary = showAll
		? formatNutrition(figures, { displayNutrients })
		: goalFigures(figures, displayNutrients);
	return hasInconsistentCalories(figures)
		? `${summary}\n${nutritionLabelWarning}`
		: summary;
}

export function fullMenuView(
	menu: MenuForDisplay,
	selection: MenuLocation = { vendorIndex: 0, category: "main", page: 0 },
): ModalView {
	const { vendorIndex, page, showNutrition } = selection;
	const vendor = menu.vendors[vendorIndex];
	if (!vendor)
		return menuMessage("Feedr has no menu for this lunch right now.");
	const view: ModalView = {
		type: "modal",
		title: {
			type: "plain_text",
			text: `Full menu · ${formatDeliveryDate(menu.date)}`,
		},
		close: { type: "plain_text", text: "Back to lunch" },
		blocks: [],
	};
	const categories = menuCategories.filter(
		(category) => vendor.items[category].length,
	);
	const category = categories.includes(selection.category)
		? selection.category
		: categories[0];
	const location = {
		vendorIndex,
		category: category ?? "main",
		page,
		showNutrition,
	};
	const nutritionToggle =
		category && nutritionButton(location, menu.goalNutrients);
	if (menu.vendors.length > 1) {
		view.blocks.push({
			type: "actions",
			elements: [
				vendorPicker(menu.vendors, location),
				...(nutritionToggle ? [nutritionToggle] : []),
			],
		});
	} else {
		view.blocks.push({
			type: "section",
			text: { type: "plain_text", text: vendorLabel(vendor) },
			accessory: nutritionToggle,
		});
	}
	if (!category) {
		view.blocks.push(planContext("This vendor has no items on the menu yet."));
		return view;
	}
	const items = vendor.items[category];
	view.blocks.push(
		categories.length > 1
			? categoryPicker(vendor, categories, location)
			: planContext(`${categoryLabels[category]} (${items.length})`),
	);
	const start = page * itemsPerPage;
	const end = Math.min(start + itemsPerPage, items.length);
	if (start >= items.length)
		return menuMessage(
			"This page is no longer available. Go back and open Full menu again.",
		);
	view.blocks.push(...profileNotice(menu.profile));
	// If a whole category is missing the same figures, explain it once.
	const activeGoals =
		!showNutrition && menu.goalNutrients?.length
			? menu.goalNutrients
			: undefined;
	const requested = activeGoals ?? (showNutrition ? nutrients : []);
	if (requested.length && menu.estimatesUnavailable)
		view.blocks.push(planContext(estimatesUnavailableMessage));
	const displayNutrients =
		items.length > 1
			? requested.filter((nutrient) =>
					items.some((item) => item.nutritionPerServing?.[nutrient]),
				)
			: requested;
	const hasEstimates = items.some((item) =>
		displayNutrients.some(
			(nutrient) => item.nutritionPerServing?.[nutrient]?.estimated,
		),
	);
	if (hasEstimates) view.blocks.push(planContext(estimateLegend));
	if (displayNutrients.length < requested.length) {
		const categoryName = categoryLabels[category].toLowerCase();
		const missing = optionList.format(
			requested.filter((nutrient) => !displayNutrients.includes(nutrient)),
		);
		let explanation: string;
		if (hasEstimates)
			explanation = `No figures are available for ${missing} in these ${categoryName}.`;
		else if (activeGoals)
			explanation = `Feedr hasn’t provided ${missing} for these ${categoryName}.`;
		else if (displayNutrients.length)
			explanation = `Feedr only lists ${optionList.format(displayNutrients)} for these ${categoryName}.`;
		else
			explanation = `Feedr hasn’t provided nutrition figures for these ${categoryName}.`;
		view.blocks.push(planContext(explanation));
	}
	const exclusionReasons = items.map((item) =>
		menuItemExclusionReason(menuItemConflicts(item, menu.profile)),
	);
	const sharedExclusion = categoryExclusionNotice(category, exclusionReasons);
	view.blocks.push(sharedExclusion ?? { type: "divider" });
	for (const [index, item] of items.slice(start, end).entries()) {
		const summary = [item.name, itemPrice(item)];
		if (item.stock !== "in-stock") summary.push(stockLabel[item.stock]);
		const exclusion = exclusionReasons[start + index];
		const itemSummary = [summary.join(" · ")];
		if (displayNutrients.length)
			itemSummary.push(
				menuNutrition(item.nutritionPerServing, displayNutrients, !activeGoals),
			);
		if (exclusion && !sharedExclusion)
			itemSummary.push(`🚫 Excluded from draft orders · ${exclusion}`);
		view.blocks.push({
			type: "section",
			text: {
				type: "plain_text",
				text: itemSummary.join("\n"),
			},
			accessory: {
				...menuButton("menu_item", "Details", {
					...location,
					itemIndex: start + index,
				}),
				accessibility_label: `Details for ${item.name}`.slice(0, 75),
			},
		} satisfies SectionBlock);
	}
	const pageButtons: Button[] = [];
	if (page > 0)
		pageButtons.push(
			menuButton("menu_previous_page", "← Previous page", {
				...location,
				page: page - 1,
			}),
		);
	if (end < items.length)
		pageButtons.push(
			menuButton("menu_next_page", "Next page →", {
				...location,
				page: page + 1,
			}),
		);
	if (pageButtons.length) {
		const range = start + 1 === end ? String(end) : `${start + 1}–${end}`;
		const pageLabel = `${categoryLabels[category]} · ${range} of ${items.length}`;
		view.blocks.push(
			{ type: "divider" },
			planContext(
				sharedExclusion
					? `${pageLabel} · All excluded from draft orders`
					: pageLabel,
			),
			{ type: "actions", elements: pageButtons },
		);
	}
	return view;
}

function foodLabels({ allergens, dietaries }: MenuChoice) {
	const allergenList = allergens?.length
		? allergens.map(foodLabelName).join(", ")
		: allergens
			? "None declared"
			: "Unknown";
	const labels = [`Allergens · ${allergenList}`];
	if (dietaries?.length)
		labels.push(`Dietary labels · ${dietaries.map(foodLabelName).join(", ")}`);
	if (!dietaries) labels.push("Dietary labels unknown");
	return labels.join("\n");
}

function choiceCost({ pricePence }: MenuChoice) {
	if (pricePence === undefined) return "Price unknown";
	return pricePence === 0 ? "Included" : `+${formatPrice(pricePence)}`;
}

function choiceDetails(
	choices: readonly MenuChoice[],
	profile: FeedrProfile,
	formatFigures?: (figures: MenuChoice["nutritionPerServing"]) => string,
) {
	if (!choices.length) return planContext("No choices listed.");
	return richTextBlock(
		choices.flatMap((choice, index) => {
			const exclusion = menuExclusion(foodConflicts(choice, profile));
			return [
				boldText(`${index ? "\n\n" : ""}${choice.name}`),
				{
					type: "text",
					text: [
						` · ${choiceCost(choice)}`,
						choice.nutritionContribution !== "no-food" &&
							formatFigures?.(choice.nutritionPerServing),
						choice.stock === "in-stock" ? undefined : stockLabel[choice.stock],
						exclusion,
						foodLabels(choice),
					]
						.filter(Boolean)
						.join("\n"),
				},
			];
		}),
	);
}

function choiceRule(minimum: number, maximum?: number) {
	if (!minimum)
		return maximum === undefined ? "Optional" : `Optional · Up to ${maximum}`;
	if (minimum === maximum) return `Choose ${minimum}`;
	return maximum === undefined
		? `Choose at least ${minimum}`
		: `Choose ${minimum}–${maximum}`;
}

function menuHeading(text: string): (HeaderBlock | SectionBlock)[] {
	if (text.length > 150) return plainTextSections(text);
	return [{ type: "header", text: { type: "plain_text", text } }];
}

export function menuItemView(
	menu: MenuForDisplay,
	location: MenuLocation,
): ModalView {
	const { vendorIndex, category, itemIndex, showNutrition = false } = location;
	const vendor = menu.vendors[vendorIndex];
	const item =
		itemIndex === undefined ? undefined : vendor?.items[category][itemIndex];
	if (!item || !vendor)
		return menuMessage(
			"This item is no longer available. Go back to the menu.",
			"Item details",
		);
	const view: ModalView = {
		type: "modal",
		title: { type: "plain_text", text: "Item details" },
		close: { type: "plain_text", text: "Back to menu" },
		blocks: [
			{
				type: "section",
				text: {
					type: "plain_text",
					text: `${formatDeliveryDate(menu.date)} · ${vendorLabel(vendor)}`,
				},
				accessory: nutritionButton(location, menu.goalNutrients),
			},
		],
	};
	const summary = [item.name, itemPrice(item), stockLabel[item.stock]];
	if (item.orderLimit) summary.push(`Limit ${item.orderLimit}`);
	view.blocks.push(...menuHeading(summary.join(" · ")));
	const { goalNutrients } = menu;
	const displayNutrients = showNutrition ? nutrients : goalNutrients;
	const formatFigures = displayNutrients?.length
		? (figures: MenuChoice["nutritionPerServing"]) =>
				menuNutrition(figures, displayNutrients, !!showNutrition)
		: undefined;
	if (formatFigures) {
		if (menu.estimatesUnavailable)
			view.blocks.push(planContext(estimatesUnavailableMessage));
		view.blocks.push(
			...plainTextSections(formatFigures(item.nutritionPerServing)),
		);
		const visibleNutrients = showNutrition ? nutrients : (goalNutrients ?? []);
		const choices = item.options?.flatMap((group) => group.choices) ?? [];
		if (
			[item, ...choices].some((food) =>
				visibleNutrients.some(
					(nutrient) => food.nutritionPerServing?.[nutrient]?.estimated,
				),
			)
		)
			view.blocks.push(planContext(estimateLegend));
	}
	view.blocks.push(...profileNotice(menu.profile));
	const exclusion = menuExclusion(menuItemConflicts(item, menu.profile));
	if (exclusion) view.blocks.push(...plainTextSections(exclusion));
	if (item.description)
		view.blocks.push(...plainTextSections(item.description));
	view.blocks.push(...plainTextSections(foodLabels(item)));
	for (const group of item.options ?? []) {
		view.blocks.push(
			{ type: "divider" },
			...menuHeading(
				`${group.name} · ${choiceRule(group.minimum, group.maximum)}`,
			),
			choiceDetails(group.choices, menu.profile, formatFigures),
		);
	}
	view.blocks.push(
		{ type: "divider" },
		...menuHeading("Ingredients"),
		...plainTextSections(item.ingredients ?? "Not provided by the vendor."),
	);
	return view;
}
