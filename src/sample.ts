import type { Journal } from './model.ts'

export const sample: Journal = {
  version: 1,
  places: [
    { id: '10000000-0000-0000-0000-000000000001', geometry: { type: 'Point', coordinates: [100.3032, 5.3568] } },
    { id: '10000000-0000-0000-0000-000000000002', geometry: { type: 'Point', coordinates: [100.2998, 5.3582] } },
  ],
  entries: [
    { id: '20000000-0000-0000-0000-000000000001', placeId: '10000000-0000-0000-0000-000000000001',
      title: 'Rain garden', category: 'Nature', date: '2026-01-10', notes: 'Synthetic sample entry for testing the map.', photo: false },
    { id: '20000000-0000-0000-0000-000000000002', placeId: '10000000-0000-0000-0000-000000000002',
      title: 'Covered walkway', category: 'Architecture', date: '2026-01-11', notes: 'Synthetic sample entry for testing categories.', photo: false },
  ],
}
