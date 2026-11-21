//! SSE upload events and heartbeat.

use super::*;

pub(super) async fn sse_events(
    State(state): State<HubState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let receiver = state.inner.events.subscribe();
    let updates = BroadcastStream::new(receiver).filter_map(|message| async move {
        let event = message.ok()?;
        let data = serde_json::to_string(&event).ok()?;
        Some(Ok(Event::default().event("upload").data(data)))
    });
    let heartbeat = futures_util::stream::unfold(
        tokio::time::interval(Duration::from_secs(5)),
        |mut interval| async move {
            interval.tick().await;
            Some((Ok(heartbeat_event()), interval))
        },
    );
    let stream = futures_util::stream::select(updates, heartbeat);
    Sse::new(stream).keep_alive(KeepAlive::default())
}

pub(super) fn heartbeat_event() -> Event {
    Event::default().event("heartbeat").data("{}")
}
