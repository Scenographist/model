# Catalogue and checkout agreement

This offline contract checks a frozen monthly offer against a complete fresh catalogue and
the Product-supplied plan policy. A single eligible price across all active products is
required. Price order, product order and page boundaries carry no authority. The offer retains
the exact price ID, currency, integer amount in minor units, monthly interval, entitlement,
catalogue revision and expiry. The test forwards only the confirmed price ID to its local
request recorder. Product remains the checkout authority.

The fixture permits at most ten pages of up to 100 results each. Failed, malformed, repeated
or unfinished reads discard the partial set. A changed offer or withdrawn plan requires
review again. A separate verified free entitlement may still support manual use. Production
plan restrictions stay in Product and are unchanged by this fixture.

The Product migration should use one shared eligible-offer selector and the existing
paginated reader, with an explicit incomplete result. A purchase based on a stale or
ambiguous snapshot stays unavailable. For rollback, discard derived offers, restore the
approved policy and re-read the catalogue before displaying live purchase actions.
The pagination reproduction supplies no diagnosis of the separately observed Plans 503.
