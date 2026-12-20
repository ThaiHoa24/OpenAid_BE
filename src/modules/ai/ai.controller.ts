import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Public } from '../../common/decorators/index.js';
import { AiService } from './ai.service.js';
import {
  DonationEvidenceQueryDto,
  GuestChatRequestDto,
  ListConversationsDto,
  RegenerateMessageDto,
  RenameConversationDto,
  SendConversationMessageDto,
  UpdateFeedbackDto,
} from './dto/chat.dto.js';

@ApiTags('AI Assistant')
@Controller('ai')
export class AiController {
  constructor(private readonly aiService: AiService) {}

  @Public()
  @Post('chat')
  @ApiOperation({
    summary: 'Chat trực tiếp với trợ lý AI OpenAid (cho khách chưa đăng nhập)',
  })
  async chatGuest(@Body() dto: GuestChatRequestDto) {
    return this.aiService.chatGuest(dto.message, dto.history);
  }

  @ApiBearerAuth('JWT-auth')
  @Get('donation-evidence')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Ảnh công khai tại các điểm đã phát lô hàng của người quyên góp' })
  getDonationEvidence(
    @CurrentUser('id') userId: string,
    @Query() query: DonationEvidenceQueryDto,
  ) {
    return this.aiService.getDonationEvidence(userId, query);
  }

  @ApiBearerAuth('JWT-auth')
  @Get('conversations')
  @ApiOperation({
    summary: 'Lấy danh sách lịch sử hội thoại của tài khoản đang đăng nhập',
  })
  async listConversations(
    @CurrentUser('id') userId: string,
    @Query() query: ListConversationsDto,
  ) {
    return this.aiService.listConversations(userId, query);
  }

  @ApiBearerAuth('JWT-auth')
  @Get('conversations/:id')
  @ApiOperation({ summary: 'Lấy tin nhắn của một cuộc hội thoại' })
  async getConversation(
    @CurrentUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.aiService.getConversation(userId, id);
  }

  @ApiBearerAuth('JWT-auth')
  @Post('conversations/messages')
  @ApiOperation({
    summary: 'Gửi tin nhắn và đồng bộ lịch sử hội thoại theo tài khoản',
  })
  async sendMessage(
    @CurrentUser('id') userId: string,
    @Body() dto: SendConversationMessageDto,
  ) {
    return this.aiService.sendUserMessage(userId, dto);
  }

  @ApiBearerAuth('JWT-auth')
  @Patch('conversations/:id')
  @ApiOperation({ summary: 'Đổi tên cuộc hội thoại' })
  async renameConversation(
    @CurrentUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RenameConversationDto,
  ) {
    return this.aiService.renameConversation(userId, id, dto.title);
  }

  @ApiBearerAuth('JWT-auth')
  @Delete('conversations/:id')
  @ApiOperation({ summary: 'Xóa cuộc hội thoại' })
  async deleteConversation(
    @CurrentUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.aiService.deleteConversation(userId, id);
  }

  @ApiBearerAuth('JWT-auth')
  @Patch('messages/:id/feedback')
  @ApiOperation({ summary: 'Lưu đánh giá like/dislike cho tin nhắn' })
  async updateFeedback(
    @CurrentUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFeedbackDto,
  ) {
    return this.aiService.updateMessageFeedback(userId, id, dto.feedback);
  }

  @ApiBearerAuth('JWT-auth')
  @Post('conversations/:id/regenerate')
  @ApiOperation({ summary: 'Tạo lại câu trả lời cho cuộc hội thoại' })
  async regenerateMessage(
    @CurrentUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RegenerateMessageDto,
  ) {
    return this.aiService.regenerateMessage(userId, id, dto.targetMessageId);
  }
}
