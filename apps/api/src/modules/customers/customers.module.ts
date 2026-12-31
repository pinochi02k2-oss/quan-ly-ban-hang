import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { CustomerRepository } from './application/ports';
import {
  AddCustomerAddress,
  AddressBook,
  CreateCustomer,
  CustomerPii,
  GetCustomer,
  LinkCustomerIdentity,
  ListCustomers,
  UpdateCustomer,
  UpdateCustomerAddress,
  RecordConsent,
  GetConsents,
} from './application/use-cases';
import { PgCustomerRepository } from './infrastructure/pg-customer.repository';
import { CustomersController } from './interface/http/customers.controller';

@Module({
  imports: [AuditModule],
  controllers: [CustomersController],
  providers: [
    { provide: CustomerRepository, useClass: PgCustomerRepository },
    CustomerPii,
    AddressBook,
    CreateCustomer,
    ListCustomers,
    GetCustomer,
    UpdateCustomer,
    LinkCustomerIdentity,
    AddCustomerAddress,
    UpdateCustomerAddress,
    RecordConsent,
    GetConsents,
  ],
  exports: [CustomerRepository, CustomerPii, AddressBook],
})
export class CustomersModule {}
