import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CashShift } from '../../entities/cash-shift.entity';
import { Settings } from '../../entities/settings.entity';
import { ShiftScheduleService } from './shift-schedule.service';
import { ShiftsController } from './shifts.controller';
import { ShiftsService } from './shifts.service';

/**
 * Kassa smenalari va Z-hisobot (AuditModule va PlanTiersModule global).
 * ShiftScheduleService — avtomatik rejimdagi klublarda smenani jadval bo'yicha
 * ochadi/yopadi; Telegram xabari audit jurnali orqali (owner-alerts) ketadi.
 */
@Module({
  imports: [TypeOrmModule.forFeature([CashShift, Settings])],
  controllers: [ShiftsController],
  providers: [ShiftsService, ShiftScheduleService],
})
export class ShiftsModule {}
