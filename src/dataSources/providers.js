// Plug-in point for a listings or market-data provider.
//
// The pilot runs on free public data only, so this list is EMPTY: nothing here
// calls a paid or card-backed API. If a provider ever earns its keep, add one
// object to PROVIDERS and the daily cron (src/refresh.js) will fill
// `provider_stats`, the map's tap detail and the price check will pick it up,
// and src/lib/providerBudget.js will cap its calls per month.
//
// A provider looks like:
//   {
//     id: 'example',                    // stable key, stored in D1
//     label: 'Example asking rents',    // shown in the UI
//     monthlyCap: 45,                   // hard cap on calls per calendar month (UTC)
//     zipCount: 45,                     // refresh the N ZIPs with the most renters
//     isConfigured: (env) => Boolean(env.EXAMPLE_KEY),
//     // One ZIP per call. Return null on failure. Shape:
//     //   { n, updated, beds: { 0..4: { median, n } } }
//     fetchZip: async (zip, env, { fetchImpl }) => ({ ... }),
//   }
//
// Rules: market/aggregate data only, terms must allow public display, and
// never call a provider from a visitor's request (cron only).

export const PROVIDERS = [];
