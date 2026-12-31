import type { MovementDoc } from './print-jobs';
import type { TransferDocument, TransferDocuments } from './transfer-board-api';
import type { TransferAuthor, TransferFilters } from './transfer-rows';

// The movement documents of the days gone by (ADR-0432), apart from the screen.

/** The most days one answer holds (the api's `DOCUMENT_DAYS`). */
export const DOCUMENT_DAYS = 31;

export const documentKey = (doc: TransferDocument) =>
  `${doc.batchId === null ? `o${doc.orders[0]?.id ?? 0}` : `b${doc.batchId}`}:${doc.warehouseId}`;

/** Who ordered what is on it, each once. */
export const orderersOf = (doc: TransferDocument) => [
  ...new Set(doc.orders.flatMap((order) => order.createdByName ?? [])),
];

export interface DocumentFilters extends TransferFilters {
  warehouse: number | null;
}

/** What the filters leave; the search reads the numbers, a load's own too, and the names. */
export function narrowDocuments(documents: readonly TransferDocument[], given: DocumentFilters) {
  const q = given.q.trim().toLowerCase();
  return documents.filter(
    (doc) =>
      (given.hall === null || doc.pipelineId === given.hall) &&
      (given.warehouse === null || doc.warehouseId === given.warehouse) &&
      (given.author === undefined ||
        doc.orders.some((order) => order.createdById === given.author)) &&
      (q === '' ||
        (doc.batchId !== null && String(doc.batchId) === q) ||
        doc.orders.some((order) =>
          [order.number, order.createdByName].some((text) => text?.toLowerCase().includes(q)),
        )),
  );
}

/** The people whose orders are on these documents, by name, with how many each has. */
export function documentAuthors(documents: readonly TransferDocument[]): TransferAuthor[] {
  const people = new Map<number, { id: number; name: string; orders: Set<number> }>();
  for (const order of documents.flatMap((doc) => doc.orders)) {
    if (order.createdById === null) continue;
    const person = people.get(order.createdById) ?? {
      id: order.createdById,
      name: order.createdByName ?? String(order.createdById),
      orders: new Set<number>(),
    };
    person.orders.add(order.id);
    people.set(person.id, person);
  }
  return [...people.values()]
    .map((person) => ({ ...person, orders: person.orders.size }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

type Names = Pick<TransferDocuments, 'halls' | 'warehouses'>;

export const warehouseNameOf = (names: Names, doc: TransferDocument) =>
  names.warehouses.find((entry) => entry.id === doc.warehouseId)?.name ?? '';
export const hallNameOf = (names: Names, doc: TransferDocument) =>
  names.halls.find((entry) => entry.pipelineId === doc.pipelineId)?.name ?? null;

/** The same paper again, saying that it is one and of when. */
export function reprintsOf(names: Names, documents: readonly TransferDocument[]): MovementDoc[] {
  return documents.flatMap((doc) => {
    const [first] = doc.orders;
    if (!first) return [];
    return [
      {
        orderId: first.id,
        batchId: doc.batchId,
        warehouseId: doc.warehouseId,
        warehouseName: warehouseNameOf(names, doc),
        hallName: hallNameOf(names, doc),
        urgent: doc.urgent,
        orderedByName: doc.batchId === null ? first.createdByName : null,
        reprintOf: doc.movedAt,
      },
    ];
  });
}
