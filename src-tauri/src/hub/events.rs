//! SSE upload events and heartbeat.

use super::*;
use axum::http::Uri;
use futures_util::StreamExt;

fn event_token(uri: &Uri, headers: &HeaderMap) -> String {
    if let Some(value) = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return value.to_string();
    }
    if let Some(value) = headers
        .get("x-filebridge-token")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return value.to_string();
    }
    uri.query()
        .and_then(|query| {
            query.split('&').find_map(|pair| {
                let (key, value) = pair.split_once('=')?;
                (key == "token" && !value.is_empty()).then(|| value.to_string())
            })
        })
        .unwrap_or_default()
}

pub(super) async fn sse_events(
    State(state): State<HubState>,
    uri: Uri,
    headers: HeaderMap,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let receiver = state.inner.events.subscribe();
    let token = event_token(&uri, &headers);
    let updates = BroadcastStream::new(receiver);
    let stream = futures_util::stream::unfold(
        (updates, tokio::time::interval(Duration::from_secs(5)), state, token),
        |(mut updates, mut interval, state, token)| async move {
            loop {
                tokio::select! {
                    message = updates.next() => {
                        let event = message?.ok()?;
                        let data = serde_json::to_string(&event).ok()?;
                        return Some((
                            Ok(Event::default().event("upload").data(data)),
                            (updates, interval, state, token),
                        ));
                    }
                    _ = interval.tick() => {
                        if !state.token_active(&token).await {
                            return None;
                        }
                        return Some((
                            Ok(heartbeat_event()),
                            (updates, interval, state, token),
                        ));
                    }
                }
            }
        },
    );
    Sse::new(stream).keep_alive(KeepAlive::default())
}

pub(super) fn heartbeat_event() -> Event {
    Event::default().event("heartbeat").data("{}")
}
