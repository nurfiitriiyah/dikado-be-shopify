import { Component } from '@theme/component';
import { morphSection } from '@theme/section-renderer';
import { cartPerformance } from '@theme/performance';

/** @extends {Component} */
class CartDiscount extends Component {
  requiredRefs = ['cartDiscountError', 'cartDiscountErrorDiscountCode', 'cartDiscountErrorShipping'];

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener('dikado:cart-transaction-complete', this.#renderTransaction);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener('dikado:cart-transaction-complete', this.#renderTransaction);
  }

  #renderTransaction = (event) => {
    const data = event.detail;
    const html = data?.sections?.[this.dataset.sectionId];
    if (!html) return;
    morphSection(this.dataset.sectionId, html);
  };

  applyDiscount = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const input = form.querySelector('input[name="discount"]');
    if (!(input instanceof HTMLInputElement) || !window.CartCheckoutSelection) return;
    const code = input.value.trim();
    if (!code) return;
    this.#clearError();
    try {
      const result = await window.CartCheckoutSelection.applyDiscount(code);
      if (!result.applicable) {
        input.value = '';
        this.#showError();
      }
    } catch (error) {
      console.error('[Cart discount] Apply failed.', error);
      this.#showError();
    } finally {
      cartPerformance.measureFromEvent('discount-update:user-action', event);
    }
  };

  removeDiscount = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event instanceof KeyboardEvent && event.key !== 'Enter') return;
    if (!window.CartCheckoutSelection) return;
    this.#clearError();
    try {
      await window.CartCheckoutSelection.removeDiscount();
    } catch (error) {
      console.error('[Cart discount] Remove failed.', error);
      this.#showError();
    }
  };

  #clearError() {
    this.refs.cartDiscountError.classList.add('hidden');
    this.refs.cartDiscountErrorDiscountCode.classList.add('hidden');
    this.refs.cartDiscountErrorShipping.classList.add('hidden');
  }

  #showError() {
    this.refs.cartDiscountError.classList.remove('hidden');
    this.refs.cartDiscountErrorDiscountCode.classList.remove('hidden');
  }
}

if (!customElements.get('cart-discount-component')) customElements.define('cart-discount-component', CartDiscount);
