# What is known about Feedr's API

Feedr has no public API. This document draws on browser recordings of Feedr's web app made in December 2026. The recordings hold personal data and are kept outside the repository.

Start with the [live checks](#confirmed-by-live-checks) and [open questions](#not-yet-verified). The numbered steps and commands in the earlier notes describe the former CLI. The Slack service uses different queries.

## Sign-in

Feedr signs users in through an Amazon Cognito user pool.

|           |                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| Endpoint  | `POST https://cognito-idp.eu-west-1.amazonaws.com/`                                                          |
| Client id | `5kva6s5oi7lma6342v6o9ql9il`. It is public and has no secret                                                 |
| Headers   | `Content-Type: application/x-amz-json-1.1` and `X-Amz-Target: AWSCognitoIdentityProviderService.<operation>` |

Operations:

- `InitiateAuth` with `AuthFlow: USER_PASSWORD_AUTH` and `AuthParameters: {USERNAME, PASSWORD}`. The recorded response held `AccessToken`, `IdToken`, `RefreshToken`, `TokenType`, and `ExpiresIn: 18000` (five hours), with an empty `ChallengeParameters`. The recorded account had no second sign-in step.
- `GetTokensFromRefreshToken` with `ClientId` and `RefreshToken`. This call is not in the recordings. AWS documents that it returns new ID and access tokens, plus a new refresh token when the app client rotates refresh tokens. With rotation, AWS documents two more things. Cognito stops accepting the original refresh token, after a grace period of up to 60 seconds. The new refresh token is valid only for the remaining lifetime of the original token.

Errors come back as HTTP 400 with `__type` and `message`, for example `NotAuthorizedException`.

### What Feedr's web app shows about sign-in

Read on 14 December 2026 from the web app's own JavaScript in the recordings, and from Feedr's sign-in page:

- The web app signs a user in from the user's browser. Its sign-in library, AWS Amplify, is set to `USER_PASSWORD_AUTH` and sends `InitiateAuth` to Amazon Cognito from the page.
- The sign-in page is `https://feedr.co/en-gb/authentication/login`. It has an email field, a password field, and a link for a forgotten password. It offers no code or link by email.
- The code contains neither `USER_AUTH` nor `EMAIL_OTP`, which are the names that Amazon Cognito uses for sign-in with a code by email. The search covered 130 JavaScript files from `feedr.co`.
- The code holds sign-in settings for three tenants of the platform that runs Feedr. Feedr's own tenant, for its regions `gb`, `nl`, `de`, and `ie`, has the user pool `eu-west-1_g3NBR9DT4`, the client id above, and the domain `cognito.feedr.co`. The other two tenants are other brands with their own user pools.
- A Feedr account can have single sign-on turned on. The code has a "Login with SSO" label, and it reads `ssoEnabled`, `domains`, and `ssoConfig { attributeMapping { userPoolAttribute samlAttribute } }` on an account.

## The GraphQL API

|                |                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| Endpoint       | `POST https://feedr.co/api/graphql`                                                                    |
| Authentication | Two cookies: `cognitoIdTokenProd` with the ID token and `cognitoAccessTokenProd` with the access token |
| Body           | `{"operationName", "query", "variables"}`                                                              |

The web app also sends an empty `authorization: Bearer` header, `x-api-key: undefined`, and `apollographql-client-name: fusion`. fuelr sends none of them.

Feedr's site sits behind Cloudflare.

## fuelr's own queries

This section records how the original CLI used Feedr. For the Slack service, see the [current Feedr client](../src/feedr).

fuelr writes smaller queries than the web app, and asks only for the fields that fuelr needs. On 15 December 2026 the maintainer decided that fuelr can use Feedr's API in any way that works, across all of fuelr, and uses a simpler way than the web app's wherever there is one. Until then each query asked only for fields that the web app asks for in the same place, with the arguments that the web app sends. The web app's queries and responses, recorded below, show which fields exist. From step 11, `ItemDetails` gives the vendors and items different aliases so that one request can ask for several items. Until step 8, `Menu` used the web app's own three aliases `mains`, `sides`, and `drinks`, because one request can ask for `menuItems` with three different filters only under three names.

| fuelr's query                  | Cut down from the web app's                               | Variables                                                              |
| ------------------------------ | --------------------------------------------------------- | ---------------------------------------------------------------------- |
| `Me`                           | `getMe`                                                   | none                                                                   |
| `LunchDays`                    | `canteenUserData`                                         | none                                                                   |
| `Menu`                         | `CanteenMenuBody_CurrentMenuItemsQueryV2` and `getMyMenu` | `$meal: Meal!`, `$date: DateTime!`, and `$filters: CCMenuItemFilters!` |
| `ItemDetails`                  | `CanteenMenuItemModal_ItemDataQuery`                      | One `ID!` variable for each vendor and each item                       |
| `OptionGroups`                 | `CanteenMenuItemModal_ItemDataQuery`                      | `$vendorId: ID!` and `$itemId: ID!`                                    |
| `PlaceOrder`                   | `UsePlaceCanteenOrder_InitiateOrderMutation`              | `$input: InitiateCCOrderInput!`                                        |
| `OrderProgress`                | `UsePlaceCanteenOrder_ProgressQuery`                      | `$progressId: String!`                                                 |
| `OrderConfirmation`            | `ccOrderByTransaction`                                    | `$transactionId: String!`                                              |
| `CancelOrderItem`              | `CancelCCOrderItem`                                       | `$id: Int!`                                                            |
| `UpdateUserAllergens`          | `UpdateUserAllergens`                                     | `$id: ID!`, `$input: UpdateUserAllergensInput!`                        |
| `UpdateUserDietaryPreferences` | `UpdateUserDietaryPreferences`                            | `$id: ID!`, `$input: UpdateUserDietaryPreferencesInput!`               |

The values that fuelr sends are the web app's recorded values, except `filters`:

- `meal` is `"lunch"`.
- `date` is the day's `date` from `upcomingCcMenus`, sent back unchanged, for example `"2026-12-14T00:00:00.000Z"`.
- `filters` is `{menuItemType: ["main", "side", "drink"], dietaries: [], allergens: []}`. The web app sends three filters, `mainsFilters` with `menuItemType: ["main"]` and `sidesFilters` and `drinksFilters` with `"side"` and `"drink"`, and `vendorFilters` with `{}`, which fuelr writes into the query as `vendorMenus(input: {})`.
- `vendorId` is the vendor's `id` from `Menu`, and `itemId` is the item's `liveMenuItem._id`. The web app's recorded `CanteenMenuItemModal_ItemDataQuery` sends the same two values.

`LunchDays` reads `me { id, allergens, dietaryPreferences, accountLocation { timezone }, upcomingCcMenus { date, lunch { menuIsPublished, orderedItems { orderPlaced } } } }`. Under `allergens` it asks for the fourteen flags, and under `dietaryPreferences` for `vegan`, `vegetarian`, `halal`, `kosher`, and `refinedSugar`.

The profile recording supplied on 16 December 2026 contains three saves. Each includes `updateUserAllergens(id: $id, input: $input)` and `updateUserDietaryPreferences(id: $id, input: $input)`. The id matches `me.id`. Each input is a flat object with every Boolean flag for the corresponding group. The mutation returns those flags directly. The dietary setting is `refinedSugar` in both directions. The website aliases it to `noRefinedSugar` on the account query. All six responses matched their inputs and the subsequent account reads. The recording shows changes to dietary preferences and submissions of unchanged allergens. On 16 December 2026, the maintainer's live run of fuelr removed Halal and verified the account settings with a fresh read. A live change to an allergen remains unverified.

fuelr sends only the changed group. The website's other requests for contact information and autopilot settings are unrelated. The recording gives no evidence of version checks, so fuelr checks both groups and the signed-in account immediately before saving and reads them back afterward. It never repeats an uncertain write.

`Menu` reads the menu of a day in one request: `ccMenu(input: {meal: $meal, date: $date}) { mealServiceData { availableSubsidy, orderedItems, timeslots { startTime, ordersAreOpen, vendorMenus(input: {}) { vendor { id, companyName, currency }, menuItems(limit: 200, filters: $filters) { items } } } } }`. The web app reads the day's timeslots, with `startTime`, in `getMyMenu`, which names no timeslot, and then the menu of one timeslot in `CanteenMenuBody_CurrentMenuItemsQueryV2`, which names the timeslot with `timeslotStart` and asks for `menuItems` three times, once for each category. The read-only check of 15 December 2026 showed that `ccMenu` without `timeslotStart` gives the day's timeslot with its `startTime` and its menu, and that one list with a filter for the three categories gives the same items as the three lists. `getMyMenu` also reads `availableSubsidy` without `timeslotStart`, and in the recordings it gave the same credit as the menu query at the same point: 18 before the order of 14 December and 1.55 after it.

`orderedItems` is `orderedItems(input: {acrossAllLocations: true}) { items { id, name, qty, amountSubsidised, canCancel, options { items { name } }, liveMenuItem { coreLiveItem { _id } } } }`. The web app's menu query asks for `orderedItems` in the same place with the same argument, and for the same fields except `amountSubsidised` and `options`, which the web app asks for on its orders page, in `GetUserCCOrders`, from the same kind of object, `CCOrderItem`. Each item of `menuItems` has `submenuId`, `vendorLocationId`, `quantityRemaining`, `liveVariation { _id, priceCustomerFacing }`, and `liveMenuItem { _id, name, shortDescription, isActive, dietaries, allergens, options { minQty }, variations { type, varType } }`. The web app asks for `variations { _id, type, priceCustomerFacing, varType }` on `liveMenuItem`. fuelr takes the category of an item from the `type` of the item's variations with the `varType` `cc`, and finds a menu that fuelr cannot read when those variations give no `type`, two different `type`s, or a `type` other than `main`, `side`, or `drink`.

Step 3 added `currency`, `submenuId`, `vendorLocationId`, and the two `_id` fields, which an order needs. Step 4 renamed the query from `Mains` to `Menu`, added the lists `sides` and `drinks`, and added the vendor's `id`, which `OptionGroups` needs. Step 5 added `shortDescription`, which the LLM reads to judge a side. Step 7 added `orderedItems`, which `ask` and `approve` compare with the lunch, and which `approve` needs to cancel an item that fuelr ordered. Step 7 also removed the menu entry's `id` from the fragment, because fuelr names a menu item by `liveMenuItem._id`. Step 8 removed the query `DeliverySlots`, which read the timeslots of a day before `Menu`, read the timeslots with `startTime` in `Menu` without `timeslotStart`, replaced the three lists and their fragment `MenuItemFields` with one list, and added `variations { type, varType }`.

`CancelOrderItem` calls `deleteCCOrderItem(id: $id) { id }`. `id` is the `id` of an item in `orderedItems`, a number. fuelr takes the item to be cancelled when Feedr returns the same `id`, and takes any other response to mean that fuelr does not know whether Feedr cancelled the item.

`ItemDetails` uses the vendor and item ids from `Menu` to read up to 50 items per request. It asks for `description`, `ingredients`, `macros_kcal`, `macros_protein`, `macros_carbs`, `macros_fat`, and the names in `options { items { item { name } } }`. A query can include `vendor_0: vendor(id: $vendor_0)` and several fields such as `vendor_0_item_0: liveMenuItem(id: $vendor_0_item_0)`. The fields come from the recorded single-item query. Live acceptance of the batched query still needs checking.

`OptionGroups` reads `vendor(id: $vendorId) { liveMenuItem(id: $itemId) { options { _id, name, minQty, maxQty, items { _id, price, item { name, dietaries, allergens } } } } }`. `propose` sends `OptionGroups` for an item whose menu entry has an option group with a `minQty` of 1 or more, or for which the user asked for option choices. From step 6, `ask` also sends `OptionGroups` for each item that the LLM opens, one request after another. The LLM can open every item with options on the day's menu, e.g. 35 items on Wednesday 16 December in the recordings. Step 6 added `maxQty`, which the web app asks for in the same place and shows as "(maximum 2)".

`PlaceOrder` calls `initiateCCOrder(input: $input) { progressId }`. `OrderProgress` reads `ccOrderProgress(progressId: $progressId) { continuationUri, detail, status }`. `OrderConfirmation` reads `ccOrderByTransaction(transactionId: $transactionId) { subsidyCreditsUsed, subtotal, itemsByVendor { items { id } } }`. Until step 7 the query was named `OrderCost` and did not ask for `itemsByVendor`. The ids are Feedr's ids for the items of the order, which fuelr saves as the items that fuelr ordered. When the confirmation does not give one id for each item of the order, fuelr does not know which ids are fuelr's items, and the lunch proposal stays unconfirmed.

The order that fuelr sends has the web app's recorded fields and no others:

- `date` is the day's `date` from `upcomingCcMenus` without the milliseconds, for example `"2026-12-14T00:00:00Z"` for `"2026-12-14T00:00:00.000Z"`. Both recorded orders named the day this way.
- `meal` is `"lunch"`, and `timeslotStart` is the `startTime` of the day's first timeslot, sent back unchanged.
- `paymentCurrency` is the vendor's `currency`, which was `"GBP"` in the recordings. `orderSource` is `"WEB"`, the only recorded value.
- Each item has `coreId`, which is the item's `liveMenuItem._id`, `variationId`, which is its `liveVariation._id`, the item's own `submenuId` and `vendorLocationId`, a `quantity`, and an `options` list. The `quantity` is 1, or, from step 6, the number of the item that the user asked for through `ask`, such as 2 for two of one drink.
- `options` has one entry for each option choice: `optionCategoryId`, which is the option group's `_id`, `optionItemId`, which is the `_id` of the choice in the option group's `items`, and a `quantity` of 1. `optionItemId` is not the `_id` of the choice's own `item`. The web app's code sends every option choice with a quantity of 1. `options` is an empty list for an item without option choices.

fuelr waits one second and then asks for the progress, up to 30 times. fuelr takes each status to mean what the web app's code takes the status to mean:

- `success` means that Feedr has placed the order. fuelr takes the transaction id from the `transactionId` in `continuationUri`.
- `error` means that Feedr did not place the order, and `place_order` raises `OrderNotPlaced`.
- Every other status, such as `in progress`, means that Feedr could still place the order, and fuelr asks again.

When the order has neither the status `success` nor the status `error` after the 30th time, fuelr does not know whether Feedr places the order, and `place_order` raises `OrderNotConfirmed`.

fuelr handles two cases differently from the web app's code:

- For a `success` that has no `continuationUri`, the web app's code asks again. fuelr takes the order to be placed and does not read Feedr's confirmation of the order.
- After an `error`, the web app's code shows the message to the user and asks again. fuelr stops asking.

For the status `error`, fuelr shows the user "Feedr returned an error:" and then the message that the web app's code shows for the status `error`, which is the `errorMessage` of `detail`. fuelr reads the `errorMessage` from a `detail` that is an object and from a `detail` that is the text of a JSON object, as the web app's code does. When `detail` has no `errorMessage`, fuelr shows the text of `detail`. When `detail` is empty, fuelr shows "Feedr returned an error: no details given." fuelr adds the full stop when Feedr's message ends without one.

fuelr takes an error from Feedr's API for `PlaceOrder`, which is a response with `errors`, to mean that Feedr places no order. `feedr.py` raises `RequestRefused` for such a response, and `place_order` then raises `OrderNotPlaced`. When `PlaceOrder` or `OrderProgress` fails in any other way, fuelr does not know whether Feedr places the order, and `place_order` raises `OrderNotConfirmed`. The other ways are a connection that drops, an HTTP error with no `errors` in the body, and a response without the expected fields.

For an HTTP error with no `errors` in the body, `feedr.py` raises `RequestFailed`, of which `RequestRefused` is a kind. When either error stops a command, the command prints the error and then "Try again in a minute."

## Operations seen in the recordings

Names are the web app's own.

### The user

`getMe`, `authGm`, `PageInit`, and `canteenUserData` all read `me`. Fields seen:

- `id`, `firstName`, `fullName`, `account { id, name }`, `accountLocation { id, label, timezone }`
- `allergens`: fourteen true/false flags. `celery`, `cereals`, `crustaceans`, `eggs`, `fish`, `lupin`, `milk`, `molluscs`, `mustard`, `nuts`, `peanuts`, `sesame`, `soybeans`, `sulphur`
- `dietaryPreferences`: five true/false flags. `vegan`, `vegetarian`, `halal`, `kosher`, and `refinedSugar`. The web app asks for `refinedSugar` under the alias `noRefinedSugar`, so fuelr asks for `refinedSugar` in `LunchDays`
- `upcomingCcMenus`: one entry per day with `date` and `lunch { menuIsPublished, openTime, closeTime, orderedItems { orderPlaced }, timeslots }`
- `wallet { balance }` and `subsidySettings { unlimitedSubsidy }`

### A day's menu

`getMyMenu($meal, $date)` reads `me.ccMenu(input: {meal, date}).mealServiceData`:

- `menuIsPublished`, `openTime`, `closeTime`, `availableSubsidy`
- `timeslots { id, startTime, endTime, ordersOpenTime, ordersCloseTime, vendorMenus { id, vendor { id, companyName, currency } } }`

`CanteenMenuBody_CurrentMenuItemsQueryV2($meal, $date, $timeslotStart, $mainsFilters, $sidesFilters, $drinksFilters, $vendorFilters)` reads the items for one timeslot. The three filters are `{menuItemType: ["main"], dietaries: [], allergens: []}` and the same with `"side"` and `"drink"`. Under `mealServiceData` it returns:

- `availableSubsidy`, `serverNow`
- `orderedItems(input: {acrossAllLocations: true}) { items { id, name, qty, unitPrice, canCancel, liveMenuItem { coreLiveItem { _id } } } }`
- `timeslots { ordersAreOpen, ordersOpenTime, ordersCloseTime, vendorMenus { vendor { id, companyName }, menuItems(limit: 200, filters: ...) { pageInfo { count }, items } } }`

The web app asks for `menuItems` three times in one request, under the aliases `mains`, `sides`, and `drinks`, each with its own filter.

Each item has:

- `id`, `submenuId`, `vendorLocationId`, `quantityRemaining`, `minimumPurchasablePrice`
- `liveVariation { _id, priceCustomerFacing, varType, orderLimit }`
- `liveMenuItem { _id, name, shortDescription, isActive, isCombo, dietaries, allergens, subAllergens { nuts, cereals }, variations { _id, type, priceCustomerFacing, varType }, options { _id, minQty, maxQty, qtyPerPerson } }`

The recorded website query omitted calories and macros. [fuelr can read them in the menu query](#browsing-a-full-menu).

### One item

`CanteenMenuItemModal_ItemDataQuery($vendorId, $itemId)` reads `vendor(id).liveMenuItem(id)`:

- `_id`, `name`, `description`, `ingredients`, `isCombo`, `dietaries`, `allergens`, `subAllergens { cereals, nuts }`
- `macros_kcal`, `macros_protein`, `macros_carbs`, `macros_sugar`, `macros_fat`, `macros_saturates`, `macros_fibre`, `macros_salt`
- `variations { _id, type, varType, priceCustomerFacing, priceExTax }`
- `options { _id, name, optionType, categoryType, position, minQty, maxQty, qtyPerPerson, items { _id, position, price, priceExTax, item { _id, name, dietaries, allergens, subAllergens } } }`

### Placing an order

1. `UsePlaceCanteenOrder_InitiateOrderMutation` calls `initiateCCOrder(input)` and returns `progressId`. The input is:

   ```
   {date, meal, timeslotStart, paymentCurrency: "GBP", orderSource: "WEB",
    items: [{coreId, variationId, quantity, submenuId, vendorLocationId,
             options: [{optionCategoryId, optionItemId, quantity}]}]}
   ```

   Several items go in one call. `options` is an empty list when an item has none.

   What the web app's code shows about quantities, read on 14 December 2026:
   - The web app's basket holds lines, each with an item, its option choices, and a `qty`. The order request has one item for each line, with `quantity` set to the line's `qty` and each option choice with the quantity 1. Two of an item with option choices are therefore one order item with the quantity 2.
   - Before the web app adds a line, it adds up the `qty` of every line with the same `liveMenuItem._id`, and refuses to add the line when the total would be more than the smaller of `liveVariation.orderLimit` and `quantityRemaining`.
   - The admin dashboard's dialog for adding an order for another user sends the item's quantity and each option choice with the quantity 1 in the same way.

   Where the web app keeps the basket, read on 15 December 2026:
   - The basket, which the page calls the cart, is state of the canteen page in the browser, held in a React state hook. Adding, changing, or removing a line sends no request, and a reload of the page empties the basket. The page also empties the basket when the user changes the day or the meal. Only checkout sends the lines, in the order request. None of the three recordings has a request about the basket.
   - Feedr therefore knows no line of a basket, and `orderedItems` lists only items of placed orders. On 15 December 2026 the maintainer put a Cherry Coke Can in the basket for Tuesday 29 December without checking out, and `fuelr propose` did not see it.
2. `UsePlaceCanteenOrder_ProgressQuery` polls `ccOrderProgress(progressId) { status, detail, continuationUri, initiationId }`. `status` was `in progress`, then `success`. On success the transaction id appears inside `detail` and `continuationUri`. It is not a field of its own.
3. `ccOrderByTransaction(transactionId)` reads the confirmation: `reference`, `date`, `meal`, `timeSlot { start, end }`, `subsidyCreditsUsed`, `personalCreditsUsed`, `subtotal`, `total`, `currency`, and `itemsByVendor { vendor { id, companyName }, supplierOrder { id, reference, arrivalTime }, items { id, name, qty, price, options { items { id, name, price } } } }`.

Read from the two recorded orders on 14 December 2026:

- The order's `date` had no milliseconds, for example `2026-12-14T00:00:00Z`. The menu requests of the same day sent `2026-12-14T00:00:00.000Z`.
- The web app asked for the progress about 0.2 seconds after the order request and got `status: "in progress"`, `detail: "Initiated"`, and an empty `continuationUri`. It asked again about 0.7 seconds later and got `status: "success"`, `detail: "Order placed, transactionId: <id>"`, and `continuationUri: "/order/confirmation/cc?transactionId=<id>"`. The id was 11 letters and digits.
- The confirmation's `reference` equalled the transaction id. Its amounts are in pounds. For an order of £16.45 within a credit of £18.00, `subsidyCreditsUsed` was 16.45, `personalCreditsUsed` was 0, `subtotal` was 16.45, and `total` was 0. The other order had 17.98, 0, 17.98, and 0. So `subtotal` is the price of the items, and `total` is what is left to pay.
- The recordings hold no order that Feedr did not place, and no order above the credit.

### What the web app's code shows about failed orders and orders above the credit

Read on 14 December 2026 from the JavaScript that two of Feedr's pages load without a sign-in: the menu page `https://feedr.co/en-gb/canteen` and the confirmation page `https://feedr.co/en-gb/order/confirmation/cc`. Every point in the first list is what the web app's code does. None of the points was observed in a response from Feedr.

- **Credit and wallet.** A user has the credit of the day, which is `availableSubsidy`, and a wallet, which is `wallet { balance }`. The web app's text for the wallet is "This is money you've added to your account yourself (1 credit = {{currency}}). You can use this money to supplement free credits." The web app's labels call the credit "Free credits" and the money in the wallet "Personal Credits". The web app also reads `account { topUpEnabled }` and `subsidySettings { unlimitedSubsidy }` on the user.
- **The basket.** The basket's "Total to pay" is the price of the basket minus `availableSubsidy` and minus the wallet balance, and never less than 0. The wallet balance counts only when `topUpEnabled` is true. With `unlimitedSubsidy`, "Total to pay" is 0.
- **An account without `topUpEnabled`.** For a basket that costs more than `availableSubsidy`, the web app turns the Checkout button off and shows "You do not have enough subsidised credits. Please edit your basket." The web app therefore sends no order above the credit for such an account. A user with `unlimitedSubsidy` is the exception: the Checkout button stays on.
- **An account with `topUpEnabled`.** Checkout places the order when `availableSubsidy` plus the wallet balance covers the basket. Otherwise Checkout opens a step with the heading "Add Funds", where the user picks a bundle of credits to buy, and the button "Order now" then places the order. The settings of Feedr's own tenant in the code give bundles of 5, 10, 20, and 30 credits, and a minimum top-up of 5.
- **The order request.** The web app adds two fields to the order, each only when the amount of the field is above 0. `minimumPaymentValue` is the price of the basket minus `availableSubsidy` and minus the wallet balance, in pence. `topupValue` is the chosen bundle, in pence. An order that `availableSubsidy` plus the wallet balance covers has neither field. An order from fuelr never has either field.
- **The progress of an order.** The web app asks for the progress up to 10 times: at once, then after waits of 0.5, 1, 2, 4, and 8 seconds, and then after four waits of 15 seconds, which is about 75 seconds in all.
  - For the status `success` with a `continuationUri`, the web app opens the `continuationUri`.
  - For the status `error`, the web app shows the user a message. The message is the `errorMessage` of `detail`, which the web app reads from a `detail` that is an object and from a `detail` that is the text of a JSON object. Without an `errorMessage`, the message is "An unexpected error occurred when placing your order. Please try again or get in contact if the issue persists." The code that asks for the progress has no condition that stops the asking after the status `error`.
  - For any other status, and for the status `success` without a `continuationUri`, the web app asks again. After the tenth time, the web app shows "There's a delay processing your order. Refresh the page to check the status and retry if needed."
- **The confirmation page.** The page shows `subtotal` as "Subtotal", `personalCreditsUsed` as "Personal credits used", `subsidyCreditsUsed` as "Free credits used", and `personalCreditsUsed` again as "Total Paid". The page reads `total` and does not show `total`.
- **An older way to order.** The web app sends `initiateCCOrder` only for an account that has the feature flag `USE_SYNCHRONOUS_CC_ORDER_PLACEMENT`. The recordings show `initiateCCOrder`, so the recorded account has the flag. For an account without the flag, the web app sends an older request. The web app then opens `/payments?authToken=<token>` when the user has an amount to pay, and `/order/confirmation/cc?transactionId=<id>` when the user has none. The error codes of the older request in the code are `OUT_OF_STOCK`, `400.19`, `400.25`, and a code that contains `PASSED_CUT_OFF`.

### How fuelr checks checkout

- The last plan read before ordering includes `me.wallet.balance`, `me.subsidySettings.unlimitedSubsidy`, and the delivery day’s `availableSubsidy`. fuelr requires an empty wallet, a capped employer allowance, and enough remaining credit for the exact lunch. It sends neither payment nor top-up fields. The live checks covered an account with top-ups enabled.
- A change in price or available credit between that read and checkout is still possible. The receipt determines the actual cost. fuelr checks `subtotal`, `subsidyCreditsUsed`, `personalCreditsUsed`, and `total` separately.
- A read-only request can combine `ccOrderProgress` with `me.ccOrders` for the reviewed menu date. The history query uses a window from one millisecond before the menu timestamp to one millisecond after it. With no progress ID, the request skips `ccOrderProgress`. A live winter receipt matched the order ID, date, office, delivery time, food, and prices.
- A missing response, an empty history, or a progress error leaves the result uncertain. fuelr checks again without resending the order. If the only evidence is an order in history, fuelr requires a single candidate for that lunch and verifies the whole receipt before treating it as the reviewed order.

### Reading and cancelling orders

- `GetUserCCOrders($userId, $input)` with `input: {periodStart, periodEnd, limit, offset}` reads `user(id).ccOrders(input) { pageInfo { offset, limit, hasMore, count }, orders { id, date, meal, isClosed, orderOpeningTime, items { id, name, qty, price, amountSubsidised, canCancel, vendor { companyName }, options { items { name, qty } } } } }`.
- `CancelCCOrderItem($id: Int!)` calls `deleteCCOrderItem(id) { id }`. It cancels one order item, so an order with two items needs two calls.

Read from the recordings on 15 December 2026:

- The web app read the user's upcoming orders with `GetUserCCOrders` and `periodStart` at midnight of the day of the recording, `periodEnd` about six months later, `limit` 10, and `offset` 0. It read past orders with `periodStart` `2000-01-01T00:00:00.000Z`.
- An order's `id` was 11 letters and digits, and equalled the transaction id and the `reference` of the order's confirmation. An item's `id` was a number of 7 digits.
- The `id` of an item was the same in three places: the `itemsByVendor` items of the confirmation, the order's items in `GetUserCCOrders`, and `orderedItems` of the menu that the web app read after the order. `CancelCCOrderItem` named the item by this `id`, and Feedr returned the same `id`.
- The one recorded cancellation cancelled the only item of an order. The next `GetUserCCOrders` listed no upcoming order, so an order whose items are all cancelled is no longer listed.
- In `GetUserCCOrders`, the item of an upcoming order had `canCancel: true`, and every item of a past order had `canCancel: false`. The `price` of an item with option choices included the choices: £17.98 for an item of £11.98 with choices of £2.50, £2.50, and £1.00.
- `orderedItems` of a day without an order was `{"items": []}`. After an order of two items, the menu of the day listed both, each with `id`, `name`, `qty` 1, `unitPrice`, `canCancel: true`, and `liveMenuItem { coreLiveItem { _id } }`, and `availableSubsidy` was 1.55 of 18. The `coreLiveItem._id` of each item was the `coreId` that the order sent. Neither ordered item had option choices.
- The confirmation listed the items of the two-item order in the order in which the order request sent them.
- In `GetUserCCOrders`, one past item had `coreLiveItem: null`.
- The confirmation, `GetUserCCOrders`, and `orderedItems` return the same kind of object, `CCOrderItem`, and the option choices of an ordered item as `options`, of the kind `CCOrderItemOptions`, with `items` of the kind `CCOrderItemOption`.
- In the one recorded order with option choices, the confirmation gave each of the 8 option choices an `id` of Feedr's own, a number. The order request had named each choice by the `_id` of the choice in the item's option groups, a text of 24 characters, so the ids differ. The `name` of each option choice, in the confirmation and in `GetUserCCOrders`, matched the name of a choice that the order sent, and the 8 names matched the 8 choices.
- In `GetUserCCOrders`, `amountSubsidised` equalled `price` for all 22 items, in pounds, as a whole number or with up to two decimals. Every item had `qty` 1.
- In the recorded menus, each menu entry's `id` held the item's `liveMenuItem._id`, and each `liveMenuItem._id` was on one entry of the day's menu: 49 entries on one day and 48 on the other.
- Each item in the recorded menus has two `variations`. The one with `varType` `cc` has the `type` of the list that Feedr gives the item in, `main`, `side`, or `drink`, for all 880 listings. The other has `varType` `gm` and no `type`.

## Facts about the data

- **Prices** are whole pence and include 20% VAT: `priceCustomerFacing` on a variation and `price` on an option choice.
- **An item's price** is the variation price plus each chosen option's price times its quantity. One recorded order checks out: 1198 + 250 + 250 + 100 = 1798 pence, and Feedr confirmed £17.98.
- **`availableSubsidy`** is in pounds and is the credit left for that day. It was 18 before an order of £16.45 and 1.55 after it. Other days stayed at 18.
- **Categories** are `main`, `side`, and `drink`. Sides include sauces and desserts.
- **Allergens:** `["none"]` means the vendor declares none. An empty list means nothing was entered. On one day 5 of 48 items had an empty list. fuelr treats an empty list as no data.
- **Combos** are items with `isCombo` true. A required option group has `minQty` of 1 or more. Option choices can add to the price. A vendor note on one combo said its ingredients, nutrition, and allergens leave out the chosen base and garnish, so the allergens of the chosen options have to be checked separately.
- **Calories and macros** are available on each item and choice. Vendors sometimes supply only calories or leave all four figures blank. A zero is a known figure.
- **Menu size:** about 49 items a day. Names and short descriptions come to about 3,000 characters a day. An item's description is about 300 characters and its ingredients 80 to 290, measured on two items.
- **Lunch days:** on Friday 11 December 2026 at 23:36, `upcomingCcMenus` listed four days, Monday 14 to Thursday 17 December. Each day's `openTime` was 14 days before the day, so the list was shorter than the ordering window. Each entry had `lunch` only, with no `breakfast` or `dinner`. On Monday 14 December 2026 at 15:54, a live run of `fuelr propose` listed seven days: 15 to 17 December and 21 to 24 December. The days of the later week joined the list between the two dates.
- **Ids of an item:** an order's `coreId` is the item's `liveMenuItem._id`, and its `variationId` is the item's `liveVariation._id`. Both are 24 hexadecimal characters. `submenuId` and `vendorLocationId` are texts of digits. An item's own `id` is a longer text that contains the core id and the variation id, and it was the same in all 14 recorded reads of one day's menu. Until step 7, fuelr saved the item's `id` with a pick and found the pick in a later read of the menu by it. From step 7, fuelr names a menu item by `liveMenuItem._id`.
- **Names** can end with a space, e.g. the main "Beef Brisket & Pulled Chicken Pho " and the drink "Still Water " in the live check of step 7. fuelr removes the spaces before and after every name that fuelr reads from Feedr: the names of menu items, option groups, option choices, ordered items, the option choices of ordered items, and vendors, and the user's first name and company.
- **Item names** can contain emoji. The live run of 14 December 2026 showed a main named "Chai Bircher Pot 🍎☕ ✨".
- **Type names:** the timeslots under `upcomingCcMenus`, under `getMyMenu`, and under the items query are all `CCMealServiceTimeslot`. A menu item is a `CCMenuItem`, and a vendor's menu is a `CCVendorMenu`.
- **Allergen names on items** are the names of the fourteen profile flags, plus `none`. The recordings held ten of them: `celery`, `cereals`, `eggs`, `fish`, `milk`, `mustard`, `none`, `sesame`, `soybeans`, and `sulphur`.
- **Allergen names in the web app:** read on 14 December 2026 from the JavaScript that Feedr's sign-in page loads, which needs no sign-in.
  - One table of English labels names the fourteen allergens. Eleven names are the API's own words: Celery, Crustaceans, Eggs, Fish, Lupin, Milk, Molluscs, Mustard, Peanuts, Sesame, and Soybeans. Three names differ: `cereals` is "Cereals containing gluten", `nuts` is "Tree nuts", and `sulphur` is "Sulphites". The table names `none` "No known allergens".
  - The same table holds Vegan, Vegetarian, Halal, Kosher, and No added refined sugar, which are the profile page's labels for the five dietary preferences.
  - A second table holds labels such as "No Fish" and "No Added Dairy" for twelve of the allergens. Where the web app shows the labels of each table was not read.
  - `propose` uses the names of the first table, in lower case, when it names the allergens that keep a main out.
- **Dietary labels:** a vendor labels each menu item and each option choice with a `dietaries` list. Read from the recordings on 14 December 2026:
  - The labels on menu items were `halal`, `highProtein`, `lowCarb`, `noDairy`, `noGluten`, `noRefinedSugar`, `pescatarian`, `plantPacked`, `vegan`, and `vegetarian`. Option choices also had `containsNuts`. No recorded item had an empty list.
  - No recorded item had `kosher`. The menu's filter panel listed `kosher` with a count of 0 on both recorded days.
  - Every item with `vegan` also had `vegetarian`.
  - Of the 15 mains on Monday 14 December, 4 had `vegetarian`, 1 had `vegan`, and 11 had `halal`. Of the 28 mains on Wednesday 16 December, 8 had `vegetarian`, 8 had `vegan`, and 24 had `halal`.
  - `noRefinedSugar` was on 2 of the 97 items of the two days. Both were drinks.
  - The profile flags `vegan`, `vegetarian`, and `halal` have the same names as the labels on items. The profile flag `refinedSugar` goes with the label `noRefinedSugar`. The label that goes with the profile flag `kosher` was not seen on an item.
  - Feedr's profile page labels the five preferences Vegan, Vegetarian, Halal, Kosher, and No added refined sugar. The page says "Set which dietary preferences you would like to see first when browsing."
  - All 18 recorded menu requests sent an empty `dietaries` list in each of the three filters.
- **Option choices:** on one recorded day 3 of 15 mains had a required option group. On another day all 28 mains had one.
- **Option groups in the two recorded item details:** read on 14 December 2026.
  - Every option group had `optionType: "ticks"`, `qtyPerPerson: null`, and `categoryType: null`. A required group had a `minQty` of 1 and a `maxQty` from 1 to 7. A group that the user can leave empty had a `minQty` of 0 and a `maxQty` of 1 or 2. No recorded group had a null `maxQty`. The 15 groups had these pairs of `minQty`, `maxQty`, and number of choices: (1, 1, 3) four times, (0, 1, 1) four times, (1, 1, 2) twice, (1, 7, 8) twice, (0, 2, 2) twice, and (0, 2, 5) once.
  - A choice has its own `price`, `dietaries`, and `allergens`. The recorded prices were 0, 50, 100, and 250 pence. A choice's `_id` differs from the `_id` of the choice's `item`.
  - The same food can be a choice in two groups, such as a first base and a second base, and the two groups can list the choices in different orders.
  - The `_id` and the order of the option groups in the item details equalled the `options` of the item in the menu list.
  - The web app's code knows two types of option group, `ticks` and `numbers`. The canteen's item dialog shows a tick box for each choice of a group of the type `ticks`, and no control for a choice of a group of the type `numbers`. A ticked choice has a quantity of 1, and once `maxQty` choices of a group are ticked, the dialog turns off the other tick boxes of the group. The dialog checks that the quantities of a group's choices add up to at least `minQty` and at most `maxQty`.
- **Kinds of side:** Feedr's data has no field that marks a side as a sauce, a dip, a dressing, or a garnish. In the recordings every item of a day had the same `submenuId`, and every side had `isMenuItem: true`. Going by their names, 7 of the 15 sides on Monday 14 December and 6 of the 15 on Wednesday 16 December were sauces, dips, dressings, or oils, and they were the cheapest sides of the day: £0.50 to £2.00 on Monday and £0.60 to £1.25 on Wednesday. The `shortDescription` of a side often only repeats the name, such as "Bbq Sauce".
- **Short descriptions:** in the three recordings, every `shortDescription` of a main, a side, or a drink was text. None was null or empty, and 464 of 880 listings repeated the item's name.
- **Item ids:** the three recordings list 97 different `liveMenuItem._id` values in 880 listings. Every id has 24 hexadecimal characters, the form of a MongoDB ObjectId. No id was listed by two vendors, no id had two names, and no vendor menu listed one id twice.
- **Sides and drinks:** on Monday 14 December the menu had 15 sides and 19 drinks, and none had an option group. On Wednesday 16 December it had 15 sides and 5 drinks. 7 of the sides had a required option group, and 2 sides had no allergen data. Sauces and desserts were sides. Side prices ran from £0.50 to £7.50, and drink prices from £2.50 to £7.96.
- **Stock:** `quantityRemaining` was one number for every main, side, and drink of a day. It was 146 before an order and 144 after an order of two items, so it counts what the vendor can still serve that day.
- **Quantities:** `liveVariation.orderLimit` was null on all 880 recorded listings, and `qtyPerPerson` was null on all 522 recorded option groups. Every item of both recorded orders had the quantity 1.
- **Variations:** in the recordings, every item had two variations, first the one with `varType` `cc` and then the one with `varType` `gm`, whose `type` was null. `liveVariation` was the `cc` one, and `minimumPurchasablePrice` equalled its `priceCustomerFacing` on every recorded item. The second read-only check of step 8 found items with two variations with `varType` `cc`, both with the same `type`, items with no `gm` variation, and a day on which every item listed the `gm` variation first.

On the recorded account the cut-off was 10:00 on the delivery day, ordering opened 14 days ahead at 12:00, there was one timeslot (12:00 to 12:30) and one vendor a day, and lunch ran Monday to Thursday. fuelr reads all of these from Feedr and assumes none of them.

## Confirmed by live checks

### Sign-in and employer credit

Before sign-in, two requests for `me` in the sign-in recording returned HTTP 200 with no account data and the GraphQL error code `UNAUTHENTICATED`. An expired session could produce a different response.

On 28 December 2026, a read of `me.account.topUpEnabled`, `me.wallet.balance`, and `me.subsidySettings.unlimitedSubsidy` confirmed the [checkout assumptions](technology-stack.md#checkout) for the test account. These settings can differ between accounts. Only `availableSubsidy` counts towards lunch.

### Lunch availability in one request

On 27 December 2026, one read of `me.upcomingCcMenus` returned the same eight dates and publication flags as a separate calendar read. For all six published dates, `lunch.availableSubsidy` and each delivery’s `startTime`, `endTime`, `ordersAreOpen`, and `ordersCloseTime` matched the separate `ccMenu` reads. The two unpublished dates had empty `timeslots` lists. Check `menuIsPublished` before interpreting an empty list.

For each vendor, `menuItems(limit: 1, filters: $filters) { pageInfo { count } }` correctly indicated whether the full list contained any mains, sides, or drinks. The check covered one vendor and one delivery per published date. It did not verify item order or multiple deliveries.

### Accepted orders and quantities

On 27 December 2026, a single query for `me.ccOrders(input: $orders)` and `me.upcomingCcMenus` returned the same upcoming orders as a separate `user(id).ccOrders` query. Use `CCUserOrderQueryInput!` with `periodStart`, `periodEnd`, `limit`, and `offset`. The order also matched a separate read of the delivery’s `ccMenu`.

- Two drinks bought together had one order item ID and `qty: 2`. Feedr returned `unitPrice: 2`, `price: 4`, and `amountSubsidised: 4` in pounds. The receipt confirmed £4 for both drinks. Use `price` once per item ID. The remaining credit was £14.
- The same item ID appeared in `orderedItems(input: {acrossAllLocations: false})`. The order item’s `accountLocation.id` matched the office. Its `vendor.id` and `ccSupplierOrder { arrivalTime arrivalTimeEnd }` matched the menu vendor and delivery window.
- Match the ordered item’s `liveMenuItem.coreLiveItem._id` to the offer’s `liveMenuItem._id` for that delivery. The menu entry’s own `id` differed in this check.

This order had no options. See [the receipt checks](#checking-purchase-receipts) for portions with options.

On 28 December 2026, the order history covered 91 past lunch dates. On 89 dates, the archived menu still showed the vendor and delivery window on the order. One date had the right window but no vendor, and one had no window. **A missing menu doesn’t mean an order was cancelled.** None of these menus showed more than one vendor or delivery window. The largest category had 58 items.

### Summer delivery dates

On 28 December 2026, two pages of order history returned 92 distinct lunch orders. All 63 British Summer Time orders used 23:00 UTC on the previous day for midnight in London. Convert `date` to the office time zone before taking the calendar day.

For one summer lunch, querying `ccMenu` with the order’s timestamp returned the matching delivery window. fuelr matched the archived menu and all 14 choices to the receipt. The receipt’s `date` matched the order timestamp, and its delivery times matched the local office times.

### Checking purchase receipts

On 27 December 2026, two existing lunches matched their `ccOrderByTransaction` receipts. One included two portions of a drink. The other included 14 options, two of which cost extra.

- **Find the receipt.** The order’s `id` in `me.ccOrders` matched the receipt’s `reference`. The receipt’s `timeSlot.start` and `timeSlot.end` were local office times.
- **Identify the food.** Match each receipt item’s `liveMenuItem.coreLiveItem._id` to the menu’s `liveMenuItem._id`. For an option, checkout takes the choice’s `_id`, while the receipt’s `liveMenuItem._id` matches the choice’s `item._id`. The receipt also gives each ordered item and option its own numeric `id`.
- **Check the amounts.** Receipt prices are in pounds. Each item’s `price` already included all portions and paid extras. Adding the item prices gave `subtotal`, which matched `subsidyCreditsUsed`. Both `personalCreditsUsed` and `total` were zero.

On 28 December 2026, fuelr used the menus to reconstruct three purchases from two website recordings. The checkout inputs matched field for field in an offline comparison. For each purchase, Feedr returned `in progress` and then `success`. The transaction ID in `continuationUri` matched the receipt’s `reference`.

| Basket                                             | Checkout                                                             | Receipt                                                   |
| -------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------- |
| One side and two portions of another               | Two lines with quantities 1 and 2, both with empty option lists      | £4.96 and £9.92, totalling £14.88                         |
| The same dish with two different sauces            | Two lines with the same `coreId` and different `optionItemId` values | Two distinct item IDs at £6.46 each, totalling £12.92     |
| Two identical salads with the same included choice | One line with `quantity: 2` and a single choice with `quantity: 1`   | One £18 line. Both the salad and the choice had `qty: 2`. |

The website omitted the option counts from its confirmation query. A separate read of the last two receipts and order history confirmed those counts. Compare an option’s `qty` with its line’s `qty` and its `unitPrice` with the price of one choice on the menu. The item’s `price` already includes the extras. The earlier receipt with two paid extras confirmed their individual `unitPrice` values.

**Two portions with the same paid extra.** On 28 December 2026, a website order for two £4.96 sides, each with a £1.25 extra, produced one receipt line. Both the item and the extra had `qty: 2`. The extra’s `unitPrice` was £1.25. The line’s `price` was £12.42, exactly 2 × (£4.96 + £1.25). fuelr matched the receipt to the menu and confirmed that employer credit covered the whole line. The order history also showed £1.25 for the extra’s `price`, so summing that field once would undercount the extras.

### Browsing a full menu

**Nutrition.** On 28 December 2026, the calendar and menu queries returned `macros_kcal`, `macros_protein`, `macros_carbs`, and `macros_fat` on `liveMenuItem` and `options.items.item` in the same request as prices. Order history exposes the same fields on `liveMenuItem.coreLiveItem` and `options.items.liveMenuItem`. fuelr treats each figure as one serving. The order’s option quantity already covers every portion.

Feedr has no field in these responses that says which choices a dish’s figures include. In order history, request `options { name minQty items { price item { _id name } } }` on `coreLiveItem`. Of 55 ordered choices checked, 52 matched exactly one group by item ID. For all 52, the menu price in pence matched the order’s `unitPrice` in pounds. Apply the [add-on rule](user-stories.md#case-21) only when the group is clear.

**What counts as an addition?** On 28 December 2026, a check of 717 option groups across 21 lunch dates and 18 vendors found these examples.

- Salad Project required an answer to **Choose your hot premium**. Only **No hot premium** was free. Adding the chosen protein to the custom salad reproduced all four figures for seven of eight set salads. The prawn Caesar differed by 0.3 kcal and less than 0.3 g per nutrient.
- HOP offered both **No dressing** and a dressing for free. Some descriptions explicitly excluded bases and garnishes from the dish’s figures, leaving the dressing unclear.
- Franco Manca listed the same vegan cheese for £2.86 under both **Pizza Extras** and **Swap Your Mozzarella**. The choice’s name and price alone can’t distinguish an addition from a replacement.

On 27 December 2026, one `me.ccMenu(input: {date: $date, meal: $meal})` query per published date returned 258 items and 100 option groups across six dates. Each date had one delivery and one vendor. Use the calendar’s timestamp for `$date`, set `$meal` to `lunch`, and read every entry in `mealServiceData.timeslots[].vendorMenus`.

- **Menu order.** Request `menuItems` three times in the same query with separate filters for mains, sides, and drinks. On the first date the results matched three separate reads, including item order. With a limit of four, an offset of four returned items five to eight in each category.
- **Item details.** Ask for ingredients, descriptions, labels, and options directly on `liveMenuItem`. The options and item details for one dish matched a separate vendor lookup. A blank ingredient list gives no information. Optional groups sometimes have a null `maxQty`. The menus included the `kosher` label.
- **Prices.** Both `liveVariation.priceCustomerFacing` and the option’s `price` are whole pence. Zero means the choice is included. [Accepted order prices](#accepted-orders-and-quantities) use pounds.

On 28 December 2026, a menu with 13 mains, 21 sides, and 13 drinks returned the same items and order with a page size of 10. At offset 20, Feedr returned an empty page for mains and drinks and the last side. Each category kept its original count and reported offset 20.

Across six current menus, 43 of 258 offers had a numeric `orderLimit`. Every offer had a stock count. All 100 option groups used `ticks` with a null `qtyPerPerson`. Two choices were inactive. An inactive choice alone doesn’t tell us whether it sold out.

### Preparing drafts from the calendar

On 27 December 2026, one `upcomingCcMenus` read matched separate `ccMenu` reads for all six open dates. The 88 mains appeared in the same order with the same offer IDs, stock, prices, and options. Each date had one vendor and one delivery.

Request mains separately from sides and drinks in the same query. Only mains need full details for a draft without a goal. Keep the item IDs and quantities for sides and drinks so fuelr can check stock for existing orders.

Some groups required two or three choices. Read `minQty` and check each choice’s `item.isActive`. One optional choice was inactive even though the main was available.

### Checking a Feedr profile against ordered food

On 27 December 2026, a standalone read of `me.allergens` and `me.dietaryPreferences` matched the same fields in the lunch plan and menu requests. Feedr returned 14 allergy flags and five dietary preference flags. Ask for `noRefinedSugar: refinedSugar` to match the menu label.

Two ordered items returned the same `allergens` and `dietaries` under `liveMenuItem.coreLiveItem` as their menu entries. For a selected option in a past order, `options.items.liveMenuItem` returned the matching option name and both label lists. The order query can read these labels without loading the menu.

### Earlier checks

Step 1, on 12 December 2026: the maintainer ran `fuelr login` on his Mac and reported that it works. `login` prints its success line only after all three of its requests succeed, so the check confirms these points:

- Feedr, and Cloudflare in front of it, accepted requests from a client that is not a browser. fuelr sent the User-Agent `fuelr/0.1.0`.
- `GetTokensFromRefreshToken` works for Feedr's client.
- Feedr's API accepts a query that is not one of the web app's own. The query was `me { id firstName account { name } }`.

Step 2, first live run on 14 December 2026: the maintainer ran `fuelr propose` with the code of 14 December and sent a screenshot of the output. The output had a lunch proposal for six lunch days and a reason for one. `propose` prints its output only after every request succeeds, so the run confirms this point:

- Feedr accepted fuelr's `LunchDays`, `DeliverySlots`, and `Mains` queries, with `dietaryPreferences { vegan vegetarian halal kosher refinedSugar }` in `LunchDays` and `dietaries` in `Mains`.

The maintainer committed step 2 later on the same day. The maintainer did not report the results of the rest of the check: the picks against Feedr's menu, the saved rows, and the dietary filter.

Step 3, on 14 December 2026: the maintainer ran `fuelr approve` for one day, and reported that the order went through and that the order was cancelled without a problem. `approve` reports a lunch as ordered only after Feedr reports the status `success`, so the check confirms these points:

- Feedr accepted fuelr's `Mains` query, as the query was named in step 3, with the fields that step 3 added: `currency`, `submenuId`, `vendorLocationId`, and the two `_id` fields.
- Feedr accepted fuelr's `PlaceOrder`, with `orderSource: "WEB"` and the day named without milliseconds, and placed the order.
- Feedr accepted fuelr's `OrderProgress`, and reported the status `success`.
- An order that fuelr placed can be cancelled.

The report did not say whether `approve` printed what the credit paid, which would confirm `OrderCost`, the query that step 7 renamed `OrderConfirmation`, or whether the credit of the day was back to its full amount after the cancellation.

Step 4, first live run of `propose` on 14 December 2026: the maintainer sent the output for one day, a main from The Kati Roll Company with three sides. `propose` prints its output only after every request succeeds, so Feedr accepted fuelr's `Menu` query with the three aliases and the fragment. The day in the output had no option choices, so the output does not show whether Feedr accepted `OptionGroups`.

Step 4, live check on 14 December 2026: the maintainer reported that the live test worked, and committed step 4. Later that day the maintainer confirmed that the ordered lunch had option choices, so the check confirms these points:

- Feedr accepted fuelr's `OptionGroups` query.
- Feedr accepted an order from fuelr with option choices, and placed the order.

Step 5, on 14 December 2026: the maintainer ran the live check and reported that everything worked. `propose` prints its output only after every request succeeds, so Feedr accepted fuelr's `Menu` query with `shortDescription`.

A check for step 8, on 15 December 2026: before step 8 was built, the maintainer ran a script on his Mac that only reads from Feedr, with fuelr's saved sign-in, for the first published lunch day, Tuesday 15 December 2026. The day had 19 active items: 7 mains, no side, and 12 drinks. The script was deleted afterwards. It showed these points:

- Feedr accepted fuelr's `Menu` query of step 7, with `name`, `amountSubsidised`, and `options { items { name } }` under `orderedItems`. The day had no ordered item, so the check did not show the values that Feedr gives for an ordered item.
- For every item, the `type` of the item's variation with `varType` `cc` was the list that Feedr gave the item in.
- One `menuItems` list with `filters: {menuItemType: ["main", "side", "drink"], dietaries: [], allergens: []}` returned the same items as the three lists. One list with `menuItemType: []` returned the same items too.
- `ccMenu(input: {meal, date})`, without `timeslotStart`, returned the day's one delivery slot with its `startTime` and the same items, under `timeslots { vendorMenus { menuItems } }`. A day's menu can therefore be read in one request, without `DeliverySlots`.

A second check for step 8, on 15 December 2026: the first part of the live check of step 8 stopped with "fuelr could not read the response sent by Feedr." The maintainer then ran a second script on his Mac that only reads from Feedr, with fuelr's saved sign-in. For each of the 9 published lunch days, from Tuesday 15 December to Wednesday 30 December, it read the menu as step 8 does, sent step 8's `Menu` request and printed what came back, and sent the same request with `timeslotStart`. The script was deleted afterwards. It showed these points:

- Step 8 read 8 of the 9 days. On Thursday 17 December, 6 of the 24 items had two variations with the `varType` `cc`, and step 8 expected one. The two variations of each of the 6 items had the same `type`, `main`.
- Some items had a variation with the `varType` `cc` and no other variation: 2 mains and 1 drink on 17 December, 1 side on 23 December, and 1 drink on 24 December.
- On Tuesday 29 December, every item listed the variation with the `varType` `gm` first. On the other days the variation with the `varType` `cc` came first.
- On all 9 days, `Menu` without `timeslotStart` returned what it returned with `timeslotStart`: `availableSubsidy` as a number, `orderedItems` as a list, one timeslot with a `startTime`, the same `ordersAreOpen`, and the same items with the same variations. `ordersAreOpen` was false on 15 December, whose ordering had closed, and on 30 December, and true on the other days. No day had an ordered item, so every list of ordered items was empty.
- The menus had from 19 to 137 items a day. Wednesday 23 December had 137: 74 mains, 30 sides, and 33 drinks.

Step 7, on 15 December 2026: the maintainer ran the live check in two runs, which `docs/design.md` describes, and sent the output of both. The runs confirm these points:

- Feedr accepted fuelr's `OrderConfirmation` with `itemsByVendor`, because `approve` printed what the credit paid for each order.
- Feedr accepted fuelr's `CancelOrderItem` and returned the id of the item, because `approve` printed "fuelr cancelled ..." for each item, which `approve` prints only after Feedr returns the id.
- Cancelling an item gives back the credit that the item used. On Wednesday 16 December, fuelr's order of £17.72 left £0.28 of the £18.00 credit. `approve` cancelled both items of the order, and Feedr took the whole of the next order, £15.76, from the credit.
- `orderedItems` in `Menu` gives `name`, `amountSubsidised`, and `options { items { name } }` of an ordered item. After the order of £17.72, `ask` gave the changed lunch the credit of £18.00, which is the £0.28 that Feedr gave plus the £17.72 that `amountSubsidised` gave for the two items. A cancelled main had its 3 option choices in brackets, with the names that the main's option groups gave the choices.
- Feedr accepted an order item from fuelr with `quantity` 2 and no option choices, and lists the item as one item with `qty` 2. `ask` then gave the changed lunch the credit of £18.00, which is the £1.00 that Feedr gave plus £11.00 for the main and £6.00 for the two drinks at £3.00 each, so the `amountSubsidised` of the item is the credit that both drinks used. One `CancelOrderItem` cancelled both drinks, and `approve` printed "fuelr cancelled 2 × Fanta Fruit Twist Can 330ml.".
- `coreLiveItem._id` of an ordered item without option choices is the menu item's `_id`, because `approve` kept the main of Tuesday 22 December, which has no option choices, through two changes of the drinks.
- An item that the maintainer ordered on Feedr's website appeared in `orderedItems` beside fuelr's items, and fuelr told the item apart by its id: `ask` refused to change the lunch and named the item. After the maintainer cancelled the item on Feedr's website, `ask` changed the lunch.
- Feedr's API can fail a request once and do the same request later: a request from `approve`, before `approve` cancelled anything, got `errors` with the message "HTTP fetch failed from 'menu-manager': 502: Bad Gateway", and the same `fuelr approve` worked when the maintainer ran it again.
- Some names that Feedr gives end with a space, as the section "Facts about the data" says.

A third run of the live check of step 7, on the same day, confirmed two more points:

- Feedr's confirmation gives one id for each item of an order: right after `fuelr approve` ordered two items, the lunch proposal was `ordered` with two ids.
- `orderedItems` gives an item with option choices the menu item's `_id` as `coreLiveItem._id`, and names its choices as the item's option groups name them, once fuelr removes the spaces around the names. `approve` kept a pho with three option choices while it cancelled the other item of the order.

Step 8, on 15 December 2026: the second run of the live check passed, which `docs/design.md` describes. It confirms these points:

- Feedr accepted fuelr's `Menu` query without `timeslotStart`, with one list of `menuItems` and `variations { type varType }`, for every published day.
- `orderedItems` from `Menu` without `timeslotStart` lists an item that fuelr ordered, with the id from Feedr's confirmation: after `approve` ordered the lunch of 17 December, `ask` found fuelr's item and reminded the maintainer to run `approve`, and `approve` cancelled the item.
- Feedr accepted an order whose `timeslotStart` came from `Menu` without `timeslotStart`.
- The one list gives some items of a category in another order than the separate list of the category. On 23 December, step 8 proposed another main of the same price than step 7, and another drink of the same price.

## Checked against the recordings

On 13 December 2026, fuelr's `propose` code was run against the recorded responses, with the web app's two aliases renamed to the field names that fuelr's `Mains` query returns:

- Every variable of fuelr's `Mains` request equalled the web app's recorded variable.
- fuelr read 15 mains for one day and 28 for the other. No allergen name on a recorded main was unknown to fuelr.
- For the first day fuelr picked a main at £17.94 within the credit of £18.00. For the second day fuelr picked nothing, because every main needed an option choice.

On 14 December 2026 the run was repeated with the dietary filter, with the web app's alias `noRefinedSugar` renamed to `refinedSugar`:

- With the recorded user's own profile, the picks were the same as on 13 December.
- With made-up profiles that had no allergens and one dietary preference each, fuelr picked a main with the label for vegan, for vegetarian, and for halal on the first day, and nothing for kosher and for no added refined sugar. On the second day fuelr picked nothing for any profile.
- A saved pick held `item_id`, `name`, `price_pence`, and `vendor_name`.

On 14 December 2026, fuelr's order code of step 3 was run against the two recorded orders. fuelr read the menu of the recorded day and placed the recorded order again, and each request got the recorded response:

- For the recorded order of two items with no options, the order that fuelr sent equalled the web app's recorded order in every field.
- For the recorded order of one item with eight option choices, the order that fuelr sent differed only in `options`, which fuelr leaves empty until step 4.
- fuelr asked for the progress twice for each order, as the web app did, and sent the progress id back unchanged.
- The transaction id that fuelr took from `continuationUri` equalled the `reference` of the recorded confirmation.
- fuelr read £16.45 and £17.98 as paid by the credit, and nothing left to pay, which are the recorded amounts.

On 14 December 2026, fuelr's code of step 4 was run against the recordings. Each request got the recorded response, and the users were made up:

- On both recorded days, every variable of fuelr's `Menu` request equalled the web app's recorded variable. fuelr read 15 mains, 15 sides, and 19 drinks on one day, and 28 mains, 15 sides, and 5 drinks on the other.
- Every `OptionGroups` request that fuelr sent had the variables of the web app's recorded `CanteenMenuItemModal_ItemDataQuery` for the same item.
- For the recorded order of one item with eight option choices, fuelr read the item's option groups, and the order that fuelr sent equalled the web app's recorded order in every field. The order of two items also equalled the recorded order.
- On Monday 14 December, the recordings hold no option groups for the 3 mains that need an option choice, so the run used the other 46 items. A user with no allergens got a main at £17.94 and nothing else, because no side or drink cost £0.06 or less. A user with milk as an allergen got a main at £15.95 and a side at £2.00, which is £17.95 of the £18.00 credit. The side was a sauce, House Chimichurri.
- On Wednesday 16 December, the recordings hold the option groups of two mains only, so the run used the 15 items that need no option choice or have recorded option groups. A user with no allergens got a main at £12.95 with four option choices, two sides, and one drink, which is £17.80 of the £18.00 credit. A halal user got White Rice as both bases, because White Rice is the only base choice with the halal label.
- Every basket cost no more than the credit.

On 14 December 2026, fuelr's code of step 5 for judging sides was run against the two recorded menus, with a fake OpenAI that recorded each request and judged every side to be eaten on its own:

- Every field that fuelr's `Menu` query asks for under `liveMenuItem`, `shortDescription` included, is a field that the web app's recorded query asks for in the same place.

On 15 December 2026, fuelr's `Menu` code of step 7 read the recorded menus. The menu read after the recorded two-item order had both items in `orderedItems`, each with `qty` 1 and the `liveMenuItem._id` that the order sent as `coreId`. The recorded menus have no `amountSubsidised` or `options` under `orderedItems`, because the web app does not ask for them there, so the run gave `amountSubsidised` the price of each item's menu entry, and `options` no choices, as the two items had none. The £1.55 of credit that the menu gave, plus the £16.45 that the two items used, made the day's full credit of £18.00, which is the credit that `ask` and `approve` use for a change to that day.

- Each day had 15 sides, and fuelr sent one request for each day. The input was 1,322 characters on Monday 14 December and 1,608 characters on Wednesday 16 December, and the instructions were 838 characters.
- A second run over the same menus sent no request, and the database held 30 judgements.

On 14 December 2026, the request of step 6 that answers a message about one day was built for the two recorded menus, with a fake OpenAI:

- The menu had 49 items on Monday 14 December and 48 on Wednesday 16 December, and the answer schema listed a key for each.
- With the options of items added, the input was 13,724 characters on Monday and 14,678 characters on Wednesday, and the instructions were 3,926 characters.
- 7 items on Monday and 35 items on Wednesday had options, and the first request offered each of them to open. The first request's answer schema listed 105 values on Monday and 131 on Wednesday: the item keys twice, and the keys of the items with options.
- On Wednesday the fake OpenAI opened the two items whose option groups the recordings hold. fuelr then sent 15 option groups with 45 choices, and the second request's input was 24,041 characters. The second request's answer schema listed 96 values, the item keys twice.
- In a second run the fake OpenAI opened all 35 items on Wednesday, and each item got the option groups of one of the two recorded items in turn. fuelr sent 262 option groups with 789 choices, and the second request's input was 179,602 characters. The second request's answer schema still listed 96 values and had 2,010 characters, because the keys of option groups and choices have a `pattern` in place of a list.
- In the recordings, Feedr answered the web app's two item requests, `CanteenMenuItemModal_ItemDataQuery`, in 165 and 216 ms, and the web app's 18 menu requests in 276 to 665 ms, with a median of 319 ms.

## Not yet verified

**Checkout**

- **A failed order.** No live check has returned a `ccOrderProgress` status of `error`. The website [continues checking after an error](#what-the-web-apps-code-shows-about-failed-orders-and-orders-above-the-credit). It’s unclear whether that status alone proves the order failed. Tests simulate receipts that omit food or prices.
- **Credit changes during checkout.** If the available credit drops after the last check, Feedr could refuse the order, use personal credits, or leave an amount due. A fully covered order can’t settle this question. Simulate these cases without risking a real charge.
- **Summer checkout.** [Past orders, menus, and receipts](#summer-delivery-dates) agree on the delivery day. The exact timestamp the website submits for a summer purchase still needs a recording.

**Menus and orders**

- **Multiple vendors or delivery windows.** Compare the calendar, each delivery’s menu, and an accepted order for a day with more than one vendor or window. A day with one of each can’t establish how Feedr distinguishes them.
- **Stock and substitutions.** Check what Feedr returns when a choice sells out, when a vendor substitutes ordered food, and when an upcoming order remains in history after its date disappears from the calendar.
- **Other menu formats.** The checks haven’t covered a category with more than 200 items, a vendor with unlimited stock, an account with unlimited subsidy, or options that use `numbers` or a non-null `qtyPerPerson`. Smaller pages [verified pagination](#browsing-a-full-menu).

**Sign-in**

- **Session expiry.** Renewal has worked on a live account. The refresh token’s lifetime, whether Feedr replaces it on renewal, and the exact reply to an expired session are still unverified. The [recorded sign-in](#sign-in-and-employer-credit) shows what happens before the user signs in.

**Cancellations**

- What Feedr returns for an item that Feedr does not cancel.
- What `canCancel` is for an item of an order whose day is still open for ordering, other than `true`.
- How much of a partly self-funded item’s price Feedr reports under `amountSubsidised`.
