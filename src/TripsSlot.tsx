import type { ComponentType } from 'react'

/**
 * Trips holds a personal itinerary, so it lives in src/private/ (git-ignored) and is loaded only when present.
 * A fresh clone has no Trips tab; drop your own src/private/Trips.tsx in to bring it back.
 */
type TripsProps = { apiKey: string; onOpenChat: () => void }
const found = import.meta.glob<{ default: ComponentType<TripsProps> }>('./private/Trips.tsx', { eager: true })
const Private = Object.values(found)[0]?.default

export const hasTrips = !!Private
export default function Trips(props: TripsProps) { return Private ? <Private {...props} /> : null }
