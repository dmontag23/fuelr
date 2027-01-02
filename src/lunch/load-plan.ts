import { createHmac } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type Insertable, type Kysely, sql, type Updateable } from "kysely";
import type { LoadLunchPlan } from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";
import { readConnectedFeedrUser } from "#src/feedr/account.ts";
import type { LunchAvailability } from "./availability.ts";
import { nextDraftOrderCheck } from "./draft-order-schedule.ts";
import { reconcileLunchUpdates } from "./lunch-updates.ts";
import {
	type EstimateNutrition,
	type MenuServing,
	selectedServings,
	vendorServings,
} from "./nutrition-estimates.ts";
import {
	isPausedDay,
	isPlannedDay,
	planOfficeDays,
	scheduleForDate,
} from "./office-days.ts";
import {
	type LunchOrder,
	type OrderedItem,
	receiptItems,
	reconcileLunchOrders,
} from "./orders.ts";
import {
	draftCheckIncomplete,
	draftSnapshot,
	type LunchDay,
	type NutritionGoal,
	nutritionGoalsSchema,
	orderSelection,
	type SavedDraft,
	savedDraftSchema,
} from "./plan.ts";
import { prepareDraft } from "./prepare-draft.ts";
import type { FeedrProfile } from "./restrictions.ts";
import { checkoutProblem } from "./reviewed-lunch.ts";

function calculateProfileFingerprint(
	key: ArrayBuffer,
	accountId: string,
	profile: FeedrProfile,
) {
	if (!profile.allergies || !profile.dietaryPreferences) return;
	return createHmac("sha256", key)
		.update(
			JSON.stringify([
				accountId,
				profile.allergies.toSorted(),
				profile.dietaryPreferences.toSorted(),
			]),
		)
		.digest();
}

function canStillPrepareLunch(
	day: LunchDay,
	officeDays: readonly number[],
	exceptions: ReadonlyMap<string, boolean>,
) {
	if (day.status === "order-unknown") return true;
	if (day.status === "draft") return true;
	if (day.status !== "unknown" && day.status !== "scheduled") return false;
	if (
		day.status === "scheduled" &&
		!day.deliveries.some(
			(delivery) => delivery.status === "open" || delivery.status === "unknown",
		)
	)
		return false;
	// If Feedr omitted the menu, the day has no buttons or schedule yet.
	// A skipped date still needs to stay out of the retry.
	return isPlannedDay(
		day.schedule ??
			scheduleForDate(
				day.date,
				officeDays,
				exceptions.get(day.date.toString()),
			),
	);
}

// A new protein target can change the figures shown on Home without changing the food.
function draftContents(draft: SavedDraft | undefined) {
	if (draft)
		return { vendorId: draft.vendorId, items: orderSelection(draft).items };
}

function partialMenu(
	day: LunchAvailability | undefined,
	needsFullMenu: boolean,
) {
	if (day?.status === "unknown") return { loadedVendorNames: [] };
	if (day?.status !== "scheduled") return;
	const menus = day.deliveries.flatMap((delivery) => delivery.vendors);
	const checkedVendors = menus.flatMap(({ id, name, mains, sides, drinks }) =>
		id && name && mains && (!needsFullMenu || (sides && drinks)) ? [name] : [],
	);
	if (checkedVendors.length < menus.length)
		return { loadedVendorNames: [...new Set(checkedVendors)] };
}

export function createLunchPlanLoader(
	database: Kysely<Database>,
	profileCheckKey: ArrayBuffer,
	estimateNutrition?: EstimateNutrition,
): LoadLunchPlan {
	return async (account, saveFeedrSession, verifiedUser, request) => {
		const scheduled = request && "retryAt" in request ? request : undefined;
		const goalChanges = request && "byDate" in request ? request : undefined;
		const officeDaysChange =
			request && ("officeDays" in request || "previousSchedule" in request)
				? request
				: undefined;
		// Turning off or rescheduling a check while Feedr responds also
		// invalidates that run. It must not save drafts or start another retry.
		const planOwner = {
			id: account.accountId,
			slack_link_id: account.linkId,
			...(scheduled && {
				draft_order_schedule_time: scheduled.scheduleTime,
				next_draft_order_check_at: scheduled.retryAt,
			}),
		};
		// A second server can start a refresh while Feedr is responding.
		// Check the revision before saving so a late reply can’t replace the newer plan.
		const planCheck = await database
			.updateTable("account")
			.set((expression) => ({
				plan_revision: expression("plan_revision", "+", 1),
			}))
			.where((where) => where.and(planOwner))
			.where("encrypted_feedr_session", "is not", null)
			.returning([
				"plan_revision",
				"office_days",
				"nutrition_goals",
				"feedr_profile_fingerprint",
			])
			.executeTakeFirst();
		if (!planCheck) return "stale";
		const currentAccount = (connection: Kysely<Database>) =>
			connection
				.selectFrom("account")
				.select([
					"office_time_zone",
					"draft_order_schedule_time",
					"private_lunch_updates_enabled",
				])
				.where((where) => where.and(planOwner))
				.where("plan_revision", "=", planCheck.plan_revision);

		const user = await readConnectedFeedrUser(
			account,
			saveFeedrSession,
			verifiedUser,
		).catch(() => undefined);
		if (user === "session-expired") return user;
		if (!user || (!user.lunchCalendar && !user.lunchOrders)) {
			// A newer refresh may already have shown a working plan in Slack.
			const current = await currentAccount(database).executeTakeFirst();
			return current ? undefined : "stale";
		}
		const {
			name,
			company,
			office,
			officeId,
			timeZone,
			lunchCalendar,
			lunchOrders,
			profile,
		} = user;
		const today = Temporal.Instant.fromEpochMilliseconds(Date.now())
			.toZonedDateTimeISO(timeZone)
			.toPlainDate()
			.toString();
		const officeKey = {
			account_id: account.accountId,
			feedr_office_id: officeId,
		};
		if (request && "officeId" in request && request.officeId !== officeId)
			return "stale";

		const savedLunches = await database
			.selectFrom("lunch")
			.select([
				sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
				"draft_order",
				"last_verified_feedr_order",
				"plan_lunch_on_date",
				"nutrition_goals_override",
			])
			.where((where) => where.and(officeKey))
			.where("delivery_date", ">=", sql<Date>`${today}::date`)
			.execute();
		const previousDefaults = nutritionGoalsSchema.parse(
			planCheck.nutrition_goals,
		);
		const previousGoalsByDate = new Map<string, readonly NutritionGoal[]>();
		const previousOrders = new Map<string, LunchOrder>();
		const savedDrafts = new Map<string, SavedDraft>();
		for (const lunch of savedLunches) {
			if (lunch.nutrition_goals_override !== null)
				previousGoalsByDate.set(
					lunch.date,
					nutritionGoalsSchema.parse(lunch.nutrition_goals_override),
				);
			if (lunch.last_verified_feedr_order)
				previousOrders.set(lunch.date, lunch.last_verified_feedr_order);
			if (lunch.draft_order) {
				const draft = savedDraftSchema.safeParse(lunch.draft_order);
				if (draft.success) savedDrafts.set(lunch.date, draft.data);
			}
		}
		const schedule = planOfficeDays(
			planCheck.office_days,
			savedLunches,
			lunchCalendar ?? [],
			lunchOrders,
			previousOrders,
			officeDaysChange,
		);
		if (schedule === "stale") return "stale";
		const {
			officeDays,
			exceptions,
			schedules,
			weeklyChange,
			oneDay,
			shouldCloseReview,
		} = schedule;
		const resumeCancelledDate =
			oneDay?.previousSchedule === "cancelled" ? oneDay.date : undefined;
		if (resumeCancelledDate) previousOrders.delete(resumeCancelledDate);

		const goalsByDate = new Map(previousGoalsByDate);
		const defaultNutritionGoals = goalChanges?.defaults
			? nutritionGoalsSchema.parse(goalChanges.defaults)
			: previousDefaults;
		if (goalChanges) {
			// A phone can save new goals while the editor is open on a Mac.
			// Check every edited date before writing any part of the change.
			let usesDefaults = !!goalChanges.defaults;
			for (const [date, { previousGoals, goals }] of goalChanges.byDate) {
				if (
					!isDeepStrictEqual(
						previousGoalsByDate.get(date) ?? null,
						previousGoals,
					)
				)
					return "stale";
				if (previousGoals === null || goals === null) usesDefaults = true;
				if (goals === null) goalsByDate.delete(date);
				else goalsByDate.set(date, nutritionGoalsSchema.parse(goals));
			}
			if (
				usesDefaults &&
				!isDeepStrictEqual(previousDefaults, goalChanges.previousDefaults)
			)
				return "stale";
		}
		const currentProfileFingerprint = calculateProfileFingerprint(
			profileCheckKey,
			account.accountId,
			profile,
		);
		const profileChanged =
			currentProfileFingerprint &&
			!planCheck.feedr_profile_fingerprint?.equals(currentProfileFingerprint);
		function clearedLastGoal(date: string) {
			return (
				(previousGoalsByDate.get(date) ?? previousDefaults).length > 0 &&
				(goalsByDate.get(date) ?? defaultNutritionGoals).length === 0
			);
		}

		const draftsWithoutGoals = new Map<
			string,
			ReturnType<typeof prepareDraft>
		>();
		function planLunch(
			day: Extract<LunchAvailability, { status: "scheduled" }>,
		) {
			const date = day.date.toString();
			return prepareDraft(day, profile, {
				previousDraft: savedDrafts.get(date),
				nutritionGoals: goalsByDate.get(date) ?? defaultNutritionGoals,
				resetPreviousPick: profileChanged || clearedLastGoal(date),
			});
		}

		// Do the slow work before locking the account. The revision check below
		// discards this plan if another device has started a newer refresh.
		let estimatesUnavailable = false;
		if (estimateNutrition && lunchOrders) {
			const servings: MenuServing[] = [];
			for (const day of lunchCalendar ?? []) {
				const date = day.date.toString();
				if (day.status !== "scheduled" || !isPlannedDay(schedules.get(date)))
					continue;
				if ((goalsByDate.get(date) ?? defaultNutritionGoals).length) {
					for (const delivery of day.deliveries) {
						if (delivery.status === "open")
							servings.push(...delivery.vendors.flatMap(vendorServings));
					}
				} else {
					// Without goals the menu cannot change the ranking. Estimate
					// only the food in the draft that the user can inspect.
					const lunch = planLunch(day);
					draftsWithoutGoals.set(date, lunch);
					if (lunch.status === "draft")
						servings.push(
							...selectedServings(day, lunch.items, lunch.vendorId),
						);
				}
			}
			for (const [date, items] of lunchOrders.itemsByDate) {
				if (typeof items === "string") continue;
				const day = lunchCalendar?.find(
					(entry) => entry.date.toString() === date,
				);
				servings.push(...selectedServings(day, items));
			}
			estimatesUnavailable =
				(await estimateNutrition(servings)) === "unavailable";
		}
		return database.transaction().execute(async (transaction) => {
			const connection = await currentAccount(transaction)
				.forUpdate()
				.executeTakeFirst();
			if (!connection) return "stale" as const;
			// After delivery, keep only purchases whose acceptance or price is still unknown.
			await transaction
				.deleteFrom("review_part")
				.where((where) => where.and(officeKey))
				.where("delivery_date", "<", sql<Date>`${today}::date`)
				.where("next_feedr_purchase_status_check_at", "is", null)
				.execute();
			await transaction
				.deleteFrom("lunch")
				.where((where) => where.and(officeKey))
				.where("delivery_date", "<", sql<Date>`${today}::date`)
				.execute();
			// A missing calendar entry tells us nothing about whether lunch was cancelled.
			const calendar = new Map(
				lunchCalendar?.map((day) => [day.date.toString(), day]),
			);
			for (const date of [
				...savedDrafts.keys(),
				...previousGoalsByDate.keys(),
				...exceptions.keys(),
			]) {
				if (!calendar.has(date))
					calendar.set(date, {
						date: Temporal.PlainDate.from(date),
						status: "unknown",
					});
			}
			// A review can still be open after Feedr withdraws the menu and
			// fuelr removes the draft. Check those reviews on schedule changes too.
			const reviews = await transaction
				.selectFrom("review_part")
				.select([
					"review_id",
					sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
					"review_snapshot",
					"feedr_purchase_status",
					"feedr_purchase_evidence",
				])
				.where((where) => where.and(officeKey))
				.$if(!officeDaysChange, (query) =>
					query.where("confirmed_at", "is not", null),
				)
				.orderBy("confirmed_at")
				.execute();
			const reviewPartsToClose: typeof reviews = [];
			const latestPurchases = new Map<string, (typeof reviews)[number]>();
			for (const review of reviews) {
				const status = review.feedr_purchase_status;
				if (shouldCloseReview(review.date)) {
					// Never discard a purchase that may have reached Feedr. An
					// accepted order can be retired only after a verified cancellation
					// and an explicit request to plan this date again.
					if (
						!status ||
						status === "checking" ||
						status === "not-sent" ||
						status === "refused" ||
						(status === "ordered" && review.date === resumeCancelledDate)
					) {
						reviewPartsToClose.push(review);
						continue;
					}
					if (oneDay) return "stale";
				}
				if (status) latestPurchases.set(review.date, review);
			}
			const receiptItemsByDate = new Map<string, OrderedItem[]>();
			for (const [date, purchase] of latestPurchases) {
				const receipt = purchase.feedr_purchase_evidence?.receipt;
				if (receipt && !previousOrders.has(date))
					receiptItemsByDate.set(
						date,
						receiptItems(purchase.review_snapshot, receipt),
					);
			}
			const { days: checkedDays, verifiedOrders } = reconcileLunchOrders(
				[...calendar.values()],
				lunchOrders,
				previousOrders,
				today,
				profile,
				receiptItemsByDate,
				!!estimateNutrition,
			);

			const accountChanges: Updateable<Database["account"]> = {};
			if (goalChanges) {
				for (const date of goalChanges.byDate.keys()) {
					if (!checkedDays.some((day) => day.date.toString() === date))
						return "stale";
				}
				if (goalChanges.defaults)
					accountChanges.nutrition_goals = JSON.stringify(
						defaultNutritionGoals,
					);
			}
			if (weeklyChange) accountChanges.office_days = officeDays;

			// Restoring the same food must not reactivate a review on another device.
			if (reviewPartsToClose.length)
				await transaction
					.deleteFrom("review_part")
					.where((where) =>
						where.or(
							reviewPartsToClose.map((part) =>
								where.and({
									review_id: part.review_id,
									delivery_date: sql<Date>`${part.date}::date`,
								}),
							),
						),
					)
					.execute();
			const days = checkedDays.map((day): LunchDay => {
				const date = day.date.toString();
				const daySchedule = schedules.get(date);
				const nutritionGoals = goalsByDate.get(date) ?? defaultNutritionGoals;
				const lunch =
					day.status === "scheduled" && isPlannedDay(daySchedule)
						? (draftsWithoutGoals.get(date) ?? planLunch(day))
						: day;
				return {
					...lunch,
					schedule: daySchedule,
					...(day.status === "scheduled" &&
						lunch.status === "draft" && {
							checkoutProblem: checkoutProblem(user, day, lunch.items),
						}),
					nutritionGoals,
					hasOwnGoals: goalsByDate.has(date),
					partialMenu: partialMenu(
						calendar.get(date),
						nutritionGoals.length > 0,
					),
				};
			});
			const incompleteDays = days.filter(
				(day) => day.partialMenu || draftCheckIncomplete(day),
			);
			const hasFailedChecks =
				!lunchCalendar ||
				!lunchOrders ||
				!currentProfileFingerprint ||
				user.hasLunchReadErrors ||
				incompleteDays.length > 0;

			if (scheduled || connection.office_time_zone !== timeZone) {
				const nextRun = nextDraftOrderCheck(
					connection.draft_order_schedule_time,
					timeZone,
				);
				const retryNeeded =
					!lunchCalendar ||
					!lunchOrders ||
					(hasFailedChecks && !incompleteDays.length) ||
					incompleteDays.some((day) =>
						canStillPrepareLunch(day, officeDays, exceptions),
					);
				accountChanges.office_time_zone = timeZone;
				accountChanges.next_draft_order_check_at =
					scheduled && retryNeeded && nextRun && scheduled.retryAt < nextRun
						? scheduled.retryAt
						: nextRun;
			}

			const updatedLunches: Insertable<Database["lunch"]>[] = [];
			const obsoleteDraftDates: string[] = [];
			const changedDraftDates = new Set<string>();
			const draftsToRecheck = new Set(savedDrafts.keys());
			for (const day of days) {
				const date = day.date.toString();
				const checked = lunchOrders && !draftCheckIncomplete(day);
				// A failed refresh keeps the saved food. Removing the last goal
				// retires that automatic pick even if the menu is missing today.
				const paused = isPausedDay(day.schedule);
				const keepDraft = (paused || !checked) && !clearedLastGoal(date);
				const editedGoals = goalChanges?.byDate.has(date);
				const editedDate = oneDay?.date === date;
				if (paused || !keepDraft) draftsToRecheck.delete(date);
				if (keepDraft && !editedGoals && !editedDate) continue;
				const verifiedOrder = checked
					? verifiedOrders.get(date)
					: previousOrders.get(date);
				const previousDraft = savedDrafts.get(date);
				const draft = keepDraft
					? previousDraft
					: day.status === "draft"
						? draftSnapshot(day)
						: undefined;
				if (
					goalChanges &&
					!paused &&
					checked &&
					!isDeepStrictEqual(draftContents(previousDraft), draftContents(draft))
				)
					changedDraftDates.add(date);
				const override = goalsByDate.get(date);
				const planLunchOnDate = exceptions.get(date);
				if (
					verifiedOrder ||
					draft ||
					override ||
					planLunchOnDate !== undefined
				) {
					updatedLunches.push({
						...officeKey,
						delivery_date: date,
						plan_lunch_on_date: planLunchOnDate ?? null,
						draft_order: draft ? JSON.stringify(draft) : null,
						last_verified_feedr_order: verifiedOrder
							? JSON.stringify(verifiedOrder)
							: null,
						nutrition_goals_override: override
							? JSON.stringify(override)
							: null,
					});
				} else if (savedDrafts.has(date) || editedGoals || editedDate) {
					obsoleteDraftDates.push(date);
				}
			}
			if (profileChanged) {
				// A failed menu read leaves the previous draft in place. Reconsider
				// it against the new restrictions the next time Feedr responds.
				accountChanges.feedr_profile_fingerprint = draftsToRecheck.size
					? null
					: currentProfileFingerprint;
			}
			if (Object.keys(accountChanges).length)
				await transaction
					.updateTable("account")
					.set(accountChanges)
					.where("id", "=", account.accountId)
					.execute();
			if (obsoleteDraftDates.length) {
				await transaction
					.deleteFrom("lunch")
					.where((where) => where.and(officeKey))
					.where(
						"delivery_date",
						"in",
						obsoleteDraftDates.map((date) => sql<Date>`${date}::date`),
					)
					.execute();
			}
			if (updatedLunches.length) {
				await transaction
					.insertInto("lunch")
					.values(updatedLunches)
					.onConflict((conflict) =>
						conflict
							.columns(["account_id", "feedr_office_id", "delivery_date"])
							.doUpdateSet(({ ref }) => ({
								plan_lunch_on_date: ref("excluded.plan_lunch_on_date"),
								draft_order: ref("excluded.draft_order"),
								nutrition_goals_override: ref(
									"excluded.nutrition_goals_override",
								),
								last_verified_feedr_order: ref(
									"excluded.last_verified_feedr_order",
								),
							})),
					)
					.execute();
			}
			// Keep the exact reviewed items visible until Feedr accounts for them.
			// The calendar can omit a day, and order history can lag behind the receipt.
			const planByDate = new Map(days.map((day) => [day.date.toString(), day]));
			for (const [date, purchase] of latestPurchases) {
				const day = planByDate.get(date);
				const status = purchase.feedr_purchase_status;
				if (!status) continue;
				if (status === "refused" || status === "not-sent") {
					if (
						day &&
						day.status !== "ordered" &&
						day.status !== "cancelled" &&
						!isPausedDay(day.schedule)
					)
						day.previousAttempt = status;
					continue;
				}
				if (
					status === "ordered" &&
					(day?.status === "ordered" || day?.status === "cancelled")
				)
					continue;
				const menu = calendar.get(date);
				planByDate.set(date, {
					status: "purchase",
					nutritionGoals: goalsByDate.get(date) ?? defaultNutritionGoals,
					hasOwnGoals: goalsByDate.has(date),
					date: Temporal.PlainDate.from(date),
					feedrMenuDate:
						menu?.status === "scheduled" ? menu.feedrMenuDate : undefined,
					purchaseStatus: status,
					review: purchase.review_snapshot,
					evidence: purchase.feedr_purchase_evidence,
					foodWarnings: day && "foodWarnings" in day ? day.foodWarnings : [],
				});
			}
			const planDays = [...planByDate.values()].sort((a, b) =>
				Temporal.PlainDate.compare(a.date, b.date),
			);
			await reconcileLunchUpdates(transaction, planDays, {
				officeKey,
				today,
				scheduled: !!scheduled,
				updatesEnabled: connection.private_lunch_updates_enabled,
				savedDrafts,
				previousOrders,
			});
			return {
				account: { name, company, office, officeId },
				defaultNutritionGoals,
				changedDraftDates,
				days: planDays,
				hasFailedChecks,
				estimatesUnavailable,
			};
		});
	};
}
