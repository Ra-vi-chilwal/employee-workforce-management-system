import { App, Button, Col, DatePicker, Divider, Drawer, Form, Input, Row, Select, Space, Switch } from 'antd';
import dayjs from 'dayjs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { departmentsApi, employeesApi, positionsApi } from '../../api/endpoints';
import { applyFieldErrors, errorMessage } from '../../utils/errors';
import type { Employee } from '../../types';

const toDate = (v?: dayjs.Dayjs | null) => (v ? v.format('YYYY-MM-DD') : undefined);

/** Create / edit form for HR. Backend validation is authoritative; errors are mapped onto fields. */
export function EmployeeFormDrawer({ employee, onClose }: { employee: Employee | null; onClose: () => void }) {
  const isNew = !employee;
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const qc = useQueryClient();
  const [createLogin, setCreateLogin] = useState(true);
  const [managerSearch, setManagerSearch] = useState('');

  const departments = useQuery({ queryKey: ['departments'], queryFn: () => departmentsApi.list() });
  const vacant = useQuery({
    queryKey: ['positions', 'vacant'],
    queryFn: () => positionsApi.list({ vacant: true, pageSize: 100 }),
  });
  const managers = useQuery({
    queryKey: ['employees', 'manager-options', managerSearch],
    queryFn: () => employeesApi.list({ q: managerSearch, status: 'ACTIVE', pageSize: 20 }),
  });

  const save = useMutation({
    mutationFn: async (v: any) => {
      const common = {
        firstName: v.firstName, lastName: v.lastName, email: v.email,
        dateOfJoining: toDate(v.dateOfJoining), departmentId: v.departmentId,
        managerId: v.managerId ?? null, phone: v.phone || null,
      };
      if (isNew) {
        return employeesApi.create({
          ...common,
          employeeCode: v.employeeCode,
          positionId: v.positionId ?? null,
          account: createLogin ? { role: v.role, password: v.password } : undefined,
        });
      }
      const body: Record<string, unknown> = { ...common, version: employee!.version };
      if ((v.positionId ?? null) !== (employee!.position?.id ?? null)) {
        body.positionId = v.positionId ?? null;
        body.positionStartDate = toDate(v.positionStartDate) ?? dayjs().format('YYYY-MM-DD');
      }
      if (v.role && v.role !== employee!.role) body.role = v.role;
      return employeesApi.update(employee!.id, body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employees'] });
      qc.invalidateQueries({ queryKey: ['employee'] });
      qc.invalidateQueries({ queryKey: ['positions'] });
      message.success(isNew ? 'Employee created' : 'Employee updated');
      onClose();
    },
    onError: (err) => { if (!applyFieldErrors(form, err)) message.error(errorMessage(err)); },
  });

  const positionOptions = [
    ...(employee?.position ? [{ value: employee.position.id, label: `${employee.position.title} (${employee.position.code}) - current` }] : []),
    ...(vacant.data?.items ?? []).map((p) => ({ value: p.id, label: `${p.title} (${p.code}) - ${p.department.name}` })),
  ];
  const managerOptions = [
    ...(employee?.manager ? [{ value: employee.manager.id, label: `${employee.manager.name} (${employee.manager.employeeCode})` }] : []),
    ...(managers.data?.items ?? [])
      .filter((m) => m.id !== employee?.id && m.id !== employee?.manager?.id)
      .map((m) => ({ value: m.id, label: `${m.firstName} ${m.lastName} (${m.employeeCode})` })),
  ];

  return (
    <Drawer
      open
      width={560}
      title={isNew ? 'New employee' : `Edit ${employee!.firstName} ${employee!.lastName}`}
      onClose={onClose}
      extra={<Space><Button onClick={onClose}>Cancel</Button><Button type="primary" loading={save.isPending} onClick={() => form.submit()}>Save</Button></Space>}
    >
      <Form
        form={form}
        layout="vertical"
        onFinish={(v) => save.mutate(v)}
        initialValues={employee ? {
          firstName: employee.firstName, lastName: employee.lastName, email: employee.email, phone: employee.phone,
          dateOfJoining: dayjs(employee.dateOfJoining), departmentId: employee.department.id,
          managerId: employee.manager?.id, positionId: employee.position?.id, role: employee.role ?? undefined,
        } : { role: 'EMPLOYEE', dateOfJoining: dayjs() }}
      >
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item name="employeeCode" label="Employee ID" rules={isNew ? [{ required: true }, { pattern: /^[A-Za-z0-9_-]{2,30}$/, message: '2-30 letters, digits, - or _' }] : []}>
              <Input disabled={!isNew} placeholder={employee?.employeeCode ?? 'EMP00123'} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="dateOfJoining" label="Date of joining" rules={[{ required: true }]}>
              <DatePicker style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={12}><Form.Item name="firstName" label="First name" rules={[{ required: true, max: 100 }]}><Input /></Form.Item></Col>
          <Col span={12}><Form.Item name="lastName" label="Last name" rules={[{ required: true, max: 100 }]}><Input /></Form.Item></Col>
          <Col span={14}><Form.Item name="email" label="Work email" rules={[{ required: true, type: 'email' }]}><Input /></Form.Item></Col>
          <Col span={10}><Form.Item name="phone" label="Phone"><Input /></Form.Item></Col>
        </Row>

        <Divider orientation="left" plain>Organization</Divider>
        <Form.Item name="departmentId" label="Department" rules={[{ required: true }]}>
          <Select
            showSearch
            optionFilterProp="label"
            loading={departments.isLoading}
            options={departments.data?.map((d) => ({ value: d.id, label: `${d.name} (${d.code})` }))}
          />
        </Form.Item>
        <Form.Item name="managerId" label="Manager" extra="Only active employees. Circular reporting lines are rejected by the server.">
          <Select
            allowClear
            showSearch
            filterOption={false}
            onSearch={setManagerSearch}
            loading={managers.isFetching}
            options={managerOptions}
            placeholder="Search by name"
          />
        </Form.Item>
        <Row gutter={12}>
          <Col span={isNew ? 24 : 14}>
            <Form.Item name="positionId" label="Position" extra="Vacant positions only. Changing it ends the current assignment.">
              <Select allowClear showSearch optionFilterProp="label" loading={vacant.isLoading} options={positionOptions} />
            </Form.Item>
          </Col>
          {!isNew && (
            <Col span={10}>
              <Form.Item name="positionStartDate" label="Position start date"><DatePicker style={{ width: '100%' }} /></Form.Item>
            </Col>
          )}
        </Row>

        <Divider orientation="left" plain>Login</Divider>
        {isNew && (
          <Form.Item label="Create login account">
            <Switch checked={createLogin} onChange={setCreateLogin} />
          </Form.Item>
        )}
        {(createLogin || !isNew) && (
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="role" label="Role" rules={isNew ? [{ required: true }] : []}>
                <Select
                  disabled={!isNew && !employee?.role}
                  options={[{ value: 'EMPLOYEE', label: 'Employee' }, { value: 'MANAGER', label: 'Manager' }, { value: 'HR_ADMIN', label: 'HR Administrator' }]}
                />
              </Form.Item>
            </Col>
            {isNew && (
              <Col span={12}>
                <Form.Item name="password" label="Initial password" rules={[{ required: true, min: 8 }]}><Input.Password /></Form.Item>
              </Col>
            )}
          </Row>
        )}
      </Form>
    </Drawer>
  );
}
