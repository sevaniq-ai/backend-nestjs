import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { TicketsService, TicketRecord } from './tickets.service.js';
import {
  CreateTicketDto,
  UpdateTicketStatusDto,
  AssignTicketDto,
  TransferTicketPodDto,
  EscalateTicketLeaderDto,
} from './dto/ticket.dto.js';
import { Public, Roles } from '../../common/auth/auth.decorators.js';
import type { AuthenticatedRequest } from '../../common/auth/jwt-auth.guard.js';

@ApiTags('Tickets')
@Controller('tickets')
export class TicketsController {
  constructor(private readonly ticketsService: TicketsService) {}

  @Public()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a new ticket with automatic Gemini AI sentiment & priority triage',
  })
  @ApiResponse({ status: 201, description: 'Ticket created and AI triage executed' })
  async create(@Body() dto: CreateTicketDto): Promise<TicketRecord> {
    return this.ticketsService.create(dto);
  }

  @ApiBearerAuth()
  @Get()
  @ApiOperation({ summary: 'List and filter tickets by status, priority, search keyword, or workspace/pod' })
  @ApiQuery({ name: 'status', required: false, enum: ['NEW', 'OPEN', 'PENDING', 'RESOLVED', 'CLOSED'] })
  @ApiQuery({ name: 'priority', required: false, enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'isMember', required: false, type: Boolean })
  @ApiQuery({ name: 'workspaceId', required: false, type: String })
  async findAll(
    @Req() req: AuthenticatedRequest,
    @Query('status') status?: string,
    @Query('priority') priority?: string,
    @Query('search') search?: string,
    @Query('isMember') isMember?: string,
    @Query('workspaceId') workspaceId?: string,
  ): Promise<TicketRecord[]> {
    const actorRole = req.user?.role?.toUpperCase();
    const effectiveIsMember = actorRole
      ? actorRole === 'AGENT' || actorRole === 'USER'
      : isMember === 'true';
    return this.ticketsService.findAll(status, priority, search, effectiveIsMember, workspaceId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get details of a single ticket by ID' })
  async findOne(@Param('id') id: string): Promise<TicketRecord> {
    return this.ticketsService.findOne(id);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Update ticket lifecycle status' })
  async updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateTicketStatusDto,
  ): Promise<TicketRecord> {
    return this.ticketsService.updateStatus(id, dto);
  }

  @Patch(':id/assign')
  @ApiOperation({ summary: 'Assign ticket to an agent' })
  async assign(@Param('id') id: string, @Body() dto: AssignTicketDto): Promise<TicketRecord> {
    return this.ticketsService.assign(id, dto);
  }

  @Patch(':id/transfer-pod')
  @ApiOperation({ summary: 'Transfer ticket to another pod (Cross-Pod Handover)' })
  async transferPod(
    @Param('id') id: string,
    @Body() dto: TransferTicketPodDto,
  ): Promise<TicketRecord> {
    return this.ticketsService.transferPod(id, dto.targetPodId, dto.handoverNote, dto.actorId);
  }

  @ApiBearerAuth()
  @Patch(':id/escalate-leader')
  @ApiOperation({ summary: 'Escalate a frontline ticket from Member (Tier 1) to Pod Leader (Tier 2)' })
  async escalateToLeader(
    @Param('id') id: string,
    @Body() dto: EscalateTicketLeaderDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<TicketRecord> {
    return this.ticketsService.escalateToLeader(
      id,
      dto.reason,
      req.user?.userId || dto.actorId,
      dto.actorName || req.user?.username,
    );
  }

  @ApiBearerAuth()
  @Roles('TENANT_OWNER')
  @Post('demo/cleanup')
  @ApiOperation({ summary: 'Clean up demo showcase tickets within your organization' })
  async cleanupDemo(@Req() req: AuthenticatedRequest): Promise<{ count: number }> {
    return this.ticketsService.cleanupDemoTickets(req.user?.organizationId);
  }
}
