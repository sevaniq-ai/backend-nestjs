import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TicketsService, isLeaderExclusiveTicket } from './tickets.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AiService } from '../ai/ai.service.js';
import type { EventsGateway } from '../events/events.gateway.js';

function makeTicketRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-11-30T00:00:00Z');
  return {
    id: 'tick-default',
    ticketNumber: 100,
    title: 'Standard support question',
    description: 'Regular customer inquiry',
    status: 'NEW',
    priority: 'MEDIUM',
    sentiment: 'NEUTRAL',
    tags: ['general-support'],
    customerId: 'cust-1',
    customerName: 'Jane Doe',
    assignedAgentId: null,
    assignedAgent: null,
    workspaceId: 'ws-pod-1',
    workspace: { id: 'ws-pod-1', name: 'Pod 01' },
    customer: { fullName: 'Jane Doe' },
    attachments: [],
    podTransfers: [],
    agentActivities: [],
    attachmentName: null,
    attachmentType: null,
    attachmentData: null,
    isHanging: false,
    hangingReason: null,
    hangingSince: null,
    resolvedAt: null,
    resolutionNotes: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('TicketsService Tier-1 vs Tier-2 Governance', () => {
  let prismaMock: {
    ticket: { findMany: ReturnType<typeof vi.fn>; findUnique: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
    message: { create: ReturnType<typeof vi.fn> };
  };
  let aiMock: AiService;
  let emitMock: ReturnType<typeof vi.fn>;
  let broadcastUpdatedMock: ReturnType<typeof vi.fn>;
  let eventsMock: EventsGateway;
  let service: TicketsService;

  beforeEach(() => {
    prismaMock = {
      ticket: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      message: {
        create: vi.fn(),
      },
    };
    aiMock = {} as unknown as AiService;
    emitMock = vi.fn();
    broadcastUpdatedMock = vi.fn();
    eventsMock = {
      broadcastTicketCreated: vi.fn(),
      broadcastTicketUpdated: broadcastUpdatedMock,
      server: { emit: emitMock },
    } as unknown as EventsGateway;

    service = new TicketsService(
      prismaMock as unknown as PrismaService,
      aiMock,
      eventsMock,
    );
  });

  it('classifies CRITICAL, URGENT, VIP, SSO, and leader-escalated tickets as Leader-exclusive', () => {
    expect(isLeaderExclusiveTicket({ priority: 'CRITICAL', sentiment: 'NEUTRAL', tags: [], title: 'Outage' })).toBe(true);
    expect(isLeaderExclusiveTicket({ priority: 'HIGH', sentiment: 'URGENT', tags: [], title: 'Billing issue' })).toBe(true);
    expect(isLeaderExclusiveTicket({ priority: 'HIGH', sentiment: 'FRUSTRATED', tags: ['vip-escalation'], title: 'Delay' })).toBe(true);
    expect(isLeaderExclusiveTicket({ priority: 'HIGH', sentiment: 'FRUSTRATED', tags: ['leader-escalated'], title: 'Refund dispute' })).toBe(true);
    expect(isLeaderExclusiveTicket({ priority: 'MEDIUM', sentiment: 'NEUTRAL', tags: [], title: 'Okta SAML SSO fails' })).toBe(true);

    expect(isLeaderExclusiveTicket({ priority: 'HIGH', sentiment: 'FRUSTRATED', tags: ['damaged-item'], title: 'Cracked screen replacement' })).toBe(false);
    expect(isLeaderExclusiveTicket({ priority: 'LOW', sentiment: 'POSITIVE', tags: ['inquiry'], title: 'Thanks for quick help' })).toBe(false);
  });

  it('filters Leader-exclusive tickets out for Member (isMember=true) while exposing full queue to Leader (isMember=false)', async () => {
    const sampleRows = [
      makeTicketRow({ id: 't-sop-1', ticketNumber: 101, priority: 'MEDIUM', sentiment: 'FRUSTRATED', title: 'Late delivery refund', tags: ['billing'] }),
      makeTicketRow({ id: 't-sop-2', ticketNumber: 102, priority: 'HIGH', sentiment: 'FRUSTRATED', title: 'Damaged luggage claim', tags: ['claims'] }),
      makeTicketRow({ id: 't-crit', ticketNumber: 103, priority: 'CRITICAL', sentiment: 'NEUTRAL', title: 'Database down', tags: ['critical-sla'] }),
      makeTicketRow({ id: 't-urg', ticketNumber: 104, priority: 'HIGH', sentiment: 'URGENT', title: 'Executive needs SLA review', tags: ['sla-breach'] }),
      makeTicketRow({ id: 't-vip', ticketNumber: 1003, priority: 'HIGH', sentiment: 'NEUTRAL', title: 'Enterprise contract penalty', tags: ['vip-escalation'] }),
      makeTicketRow({ id: 't-esc', ticketNumber: 105, priority: 'HIGH', sentiment: 'FRUSTRATED', title: 'Agent-escalated refund dispute', tags: ['leader-escalated'] }),
    ];

    prismaMock.ticket.findMany.mockResolvedValue(sampleRows);

    const memberTickets = await service.findAll(undefined, undefined, undefined, true, 'ws-pod-1');
    expect(memberTickets.map((t) => t.id)).toEqual(['t-sop-1', 't-sop-2']);

    const leaderTickets = await service.findAll(undefined, undefined, undefined, false, 'ws-pod-1');
    expect(leaderTickets.map((t) => t.id)).toEqual(['t-sop-1', 't-sop-2', 't-crit', 't-urg', 't-vip', 't-esc']);
  });

  it('escalates a Tier-1 ticket to Pod Leader, adds leader-escalated tag, logs internal note, and emits events', async () => {
    const baseRow = makeTicketRow({
      id: 't-sop-1',
      ticketNumber: 101,
      priority: 'MEDIUM',
      sentiment: 'FRUSTRATED',
      tags: ['billing'],
    });
    prismaMock.ticket.findUnique.mockResolvedValue(baseRow);
    prismaMock.ticket.update.mockResolvedValue({
      ...baseRow,
      priority: 'HIGH',
      status: 'OPEN',
      tags: ['billing', 'leader-escalated'],
      updatedAt: new Date('2026-11-30T01:00:00Z'),
    });
    prismaMock.message.create.mockResolvedValue({ id: 'msg-1' });

    const escalated = await service.escalateToLeader(
      't-sop-1',
      'Customer rejected SOP refund cap and demanded manager review.',
      'usr-mimi',
      'Mimi',
    );

    expect(escalated.tags).toContain('leader-escalated');
    expect(escalated.priority).toBe('HIGH');
    expect(prismaMock.message.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ticketId: 't-sop-1',
          type: 'INTERNAL_NOTE',
          content: expect.stringContaining('[ESCALATED TO POD LEADER by Mimi]:'),
        }),
      }),
    );
    expect(emitMock).toHaveBeenCalledWith(
      'ticket:escalated',
      expect.objectContaining({ reason: 'Customer rejected SOP refund cap and demanded manager review.' }),
    );
    expect(broadcastUpdatedMock).toHaveBeenCalled();
  });
});
