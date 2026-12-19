import { QueueBudget, SeenSet } from '../../services/mediators/hyperswarm/src/limits.ts';

describe('SeenSet', () => {
    it('reports a key once', () => {
        const seen = new SeenSet(10);

        expect(seen.add('a')).toBe(true);
        expect(seen.add('a')).toBe(false);
        expect(seen.size).toBe(1);
    });

    it('forgets the least recently added or seen key when full', () => {
        const seen = new SeenSet(2);
        seen.add('a');
        seen.add('b');
        expect(seen.add('a')).toBe(false);

        seen.add('c');

        expect(seen.has('a')).toBe(true);
        expect(seen.has('b')).toBe(false);
        expect(seen.has('c')).toBe(true);
        expect(seen.size).toBe(2);
    });

    it('adds a deleted key again', () => {
        const seen = new SeenSet(2);
        seen.add('a');

        seen.delete('a');

        expect(seen.add('a')).toBe(true);
    });
});

describe('QueueBudget', () => {
    it('admits tasks up to the task limit', () => {
        const budget = new QueueBudget(2, 1000);

        expect(budget.admit(1)).toBe(true);
        expect(budget.admit(1)).toBe(true);
        expect(budget.admit(1)).toBe(false);

        budget.release(1);
        expect(budget.admit(1)).toBe(true);
    });

    it('admits bytes up to the byte limit', () => {
        const budget = new QueueBudget(10, 100);

        expect(budget.admit(60)).toBe(true);
        expect(budget.admit(41)).toBe(false);
        expect(budget.admit(40)).toBe(true);
        expect(budget.bytes).toBe(100);
        expect(budget.tasks).toBe(2);
    });

    it('never counts below zero', () => {
        const budget = new QueueBudget(1, 10);

        budget.release(5);

        expect(budget.tasks).toBe(0);
        expect(budget.bytes).toBe(0);
        expect(budget.admit(10)).toBe(true);
    });
});
