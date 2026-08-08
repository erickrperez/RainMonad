// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PolicyLedger} from "../src/PolicyLedger.sol";

contract PolicyLedgerTest is Test {
    PolicyLedger ledger;
    address operator = address(0xA11CE);
    bytes32 taskId = keccak256("lunch-order");

    function setUp() public {
        ledger = new PolicyLedger();
    }

    function _commitDefaultPolicy() internal {
        uint16[] memory mccs = new uint16[](1);
        mccs[0] = 5812;
        vm.prank(operator);
        ledger.commitPolicy(taskId, 8000, mccs, uint64(block.timestamp + 2 hours), "lunch for design review");
    }

    function test_CommitPolicy_HappyPath() public {
        _commitDefaultPolicy();
        PolicyLedger.Policy memory p = ledger.getPolicy(taskId);
        assertEq(p.operator, operator);
        assertEq(p.budgetCents, 8000);
        assertEq(p.spentCents, 0);
        assertTrue(p.exists);
        assertTrue(ledger.isAllowedMcc(taskId, 5812));
        assertFalse(ledger.isAllowedMcc(taskId, 5732));
    }

    function test_CommitPolicy_DuplicateTaskIdReverts() public {
        _commitDefaultPolicy();
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.PolicyAlreadyExists.selector, taskId));
        ledger.commitPolicy(taskId, 1000, new uint16[](0), uint64(block.timestamp + 1 hours), "second attempt");
    }

    function test_Reserve_NonOperatorReverts() public {
        _commitDefaultPolicy();
        address stranger = address(0xBEEF);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.NotOperator.selector, stranger, operator));
        ledger.reserve(taskId, 100, 5812, "Sunrise Deli");
    }

    function test_Reserve_ExpiredPolicyReverts() public {
        _commitDefaultPolicy();
        vm.warp(block.timestamp + 3 hours);
        vm.prank(operator);
        vm.expectRevert(); // PolicyExpired — timestamp is part of the error, not asserted exactly
        ledger.reserve(taskId, 100, 5812, "Sunrise Deli");
    }

    function test_Reserve_ExceedingBudgetReverts() public {
        _commitDefaultPolicy();
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.BudgetExceeded.selector, taskId, 8001, 8000));
        ledger.reserve(taskId, 8001, 5812, "Sunrise Deli");
    }

    function test_ReserveFinalize_SettledWithinBudget_UpdatesSpent() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 6140, 5812, "Sunrise Deli");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 6140, "rain:txn_123");
        vm.stopPrank();

        PolicyLedger.Policy memory p = ledger.getPolicy(taskId);
        assertEq(p.spentCents, 6140);
        assertEq(p.reservedCents, 0);
    }

    function test_ReserveFinalize_Declined_ReleasesHoldWithoutSpending() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 1200, 5732, "TechDirect");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.DECLINED, 1200, "scoped_card_mcc_not_allowed");
        vm.stopPrank();

        PolicyLedger.Policy memory p = ledger.getPolicy(taskId);
        assertEq(p.spentCents, 0);
        assertEq(p.reservedCents, 0);
    }

    function test_Finalize_Refund_DecrementsSpent_EvenAtMaxBudget() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 8000, 5812, "Sunrise Deli");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 8000, "rain:txn_full");
        assertEq(ledger.getPolicy(taskId).spentCents, 8000);

        // Refund can follow even though budget is fully spent, and does not
        // require a fresh reservation (PRD §6 rule 7: exempt from all checks).
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.REFUNDED, 500, "rain:refund_partial");
        vm.stopPrank();

        assertEq(ledger.getPolicy(taskId).spentCents, 7500);
    }

    function test_Finalize_Overage_SaturatesAndEmitsBudgetOverage() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 1000, 5812, "Sunrise Deli");

        vm.expectEmit(true, true, false, true);
        emit PolicyLedger.BudgetOverage(taskId, rid, 400);
        // Rain's 1.2x hold ceiling case: authorized $10, actually settled $8400 total overage.
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 8400, "rain:txn_overage");
        vm.stopPrank();

        // spentCents saturates at budgetCents (8000), never exceeds it.
        assertEq(ledger.getPolicy(taskId).spentCents, 8000);
    }

    function test_Finalize_DoubleFinalizeReverts() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 500, 5812, "Sunrise Deli");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 500, "rain:txn_1");

        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.ReservationNotActive.selector, rid));
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 500, "rain:txn_1_again");
        vm.stopPrank();
    }

    function test_Finalize_UnknownReservationReverts() public {
        _commitDefaultPolicy();
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.ReservationNotFound.selector, uint256(999)));
        ledger.finalize(taskId, 999, PolicyLedger.Outcome.SETTLED, 100, "rain:ghost");
    }

    function test_IsAllowedMcc_EmptyIsUnrestricted() public {
        vm.prank(operator);
        ledger.commitPolicy(taskId, 5000, new uint16[](0), uint64(block.timestamp + 1 hours), "unrestricted");
        assertTrue(ledger.isAllowedMcc(taskId, 5812));
        assertTrue(ledger.isAllowedMcc(taskId, 9999));
    }

    function test_Receipt_SeqIncrementsPerTask() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 r1 = ledger.reserve(taskId, 100, 5812, "A");
        ledger.finalize(taskId, r1, PolicyLedger.Outcome.SETTLED, 100, "first");
        uint256 r2 = ledger.reserve(taskId, 100, 5812, "B");

        vm.expectEmit(true, true, false, false);
        emit PolicyLedger.ReceiptRecorded(taskId, 2, PolicyLedger.Rail.CARD, PolicyLedger.Outcome.SETTLED, 0, bytes32(0), "", 0, 0, "");
        ledger.finalize(taskId, r2, PolicyLedger.Outcome.SETTLED, 100, "second");
        vm.stopPrank();
    }
}
