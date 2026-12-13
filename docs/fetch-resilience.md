# Fetch resilience

`fetchSubscription` performs one bounded retry for a Fetch `TypeError` transport
failure or an upstream `502`, `503`, or `504`. Other egress exceptions fail
closed without retry. The retry waits at most 100 ms and shares
the original request-wide deadline; it does not extend the configured timeout.
The URL is revalidated and public DNS answers are checked again before retrying.
Redirects remain manual, and cross-origin redirects still discard caller-provided
headers. Only the transient response body is cancelled; permanent HTTP errors,
invalid responses, oversized bodies, invalid DNS answers and body-stream failures
are not retried. This is a best-effort GET recovery, not a delivery guarantee.

The retry does not enable remote requests. Existing deployment egress policy,
public-address screening, timeout/body limits and disabled-by-default outbound
capability remain required for every attempt.
