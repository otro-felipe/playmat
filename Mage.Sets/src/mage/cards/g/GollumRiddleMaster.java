package mage.cards.g;

import mage.MageInt;
import mage.abilities.Ability;
import mage.abilities.Mode;
import mage.abilities.TriggeredAbilityImpl;
import mage.abilities.common.AsEntersBattlefieldAbility;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.DrawCardSourceControllerEffect;
import mage.abilities.effects.common.GainLifeEffect;
import mage.abilities.effects.common.LoseLifeOpponentsEffect;
import mage.abilities.effects.common.counter.AddCountersSourceEffect;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.choices.Choice;
import mage.choices.ChoiceImpl;
import mage.constants.CardType;
import mage.constants.Outcome;
import mage.constants.SubType;
import mage.constants.SuperType;
import mage.constants.Zone;
import mage.counters.CounterType;
import mage.game.Game;
import mage.game.events.GameEvent;
import mage.game.permanent.Permanent;
import mage.game.stack.Spell;
import mage.players.Player;
import mage.util.CardUtil;

import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class GollumRiddleMaster extends CardImpl {

    static final String ODD = "Odd";
    static final String EVEN = "Even";

    public GollumRiddleMaster(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.CREATURE}, "{1}{B}");

        this.supertype.add(SuperType.LEGENDARY);
        this.subtype.add(SubType.HALFLING);
        this.subtype.add(SubType.HORROR);
        this.power = new MageInt(3);
        this.toughness = new MageInt(1);

        // As Gollum enters, choose odd or even. (Zero is even.)
        this.addAbility(new AsEntersBattlefieldAbility(new GollumRiddleMasterChooseEffect()));

        // Whenever an opponent casts a spell with mana value of the chosen quality, choose one that hasn't been chosen --
        // * Put a +1/+1 counter on Gollum.
        // * Each opponent loses 2 life and you gain 2 life.
        // * Draw a card.
        this.addAbility(new GollumRiddleMasterTriggeredAbility());
    }

    private GollumRiddleMaster(final GollumRiddleMaster card) {
        super(card);
    }

    @Override
    public GollumRiddleMaster copy() {
        return new GollumRiddleMaster(this);
    }

    static String key(UUID sourceId) {
        return "GollumRiddleMaster_" + sourceId;
    }
}

class GollumRiddleMasterChooseEffect extends OneShotEffect {

    GollumRiddleMasterChooseEffect() {
        super(Outcome.Benefit);
        staticText = "choose odd or even. <i>(Zero is even.)</i>";
    }

    private GollumRiddleMasterChooseEffect(final GollumRiddleMasterChooseEffect effect) {
        super(effect);
    }

    @Override
    public GollumRiddleMasterChooseEffect copy() {
        return new GollumRiddleMasterChooseEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        Permanent permanent = game.getPermanentEntering(source.getSourceId());
        if (controller == null) {
            return false;
        }
        Choice choice = new ChoiceImpl(true);
        choice.setMessage("Choose odd or even");
        choice.setChoices(new LinkedHashSet<>(Arrays.asList(GollumRiddleMaster.ODD, GollumRiddleMaster.EVEN)));
        if (!controller.choose(outcome, choice, game)) {
            return false;
        }
        game.getState().setValue(GollumRiddleMaster.key(source.getSourceId()), choice.getChoice());
        game.informPlayers(controller.getLogName() + " chooses " + choice.getChoice() + CardUtil.getSourceLogName(game, source));
        if (permanent != null) {
            permanent.addInfo("chosen quality", CardUtil.addToolTipMarkTags("Chosen: " + choice.getChoice()), game);
        }
        return true;
    }
}

class GollumRiddleMasterTriggeredAbility extends TriggeredAbilityImpl {

    GollumRiddleMasterTriggeredAbility() {
        super(Zone.BATTLEFIELD, new AddCountersSourceEffect(CounterType.P1P1.createInstance()));
        Mode drain = new Mode(new LoseLifeOpponentsEffect(2));
        drain.addEffect(new GainLifeEffect(2).concatBy("and"));
        this.addMode(drain);
        this.addMode(new Mode(new DrawCardSourceControllerEffect(1)));
        this.getModes().setLimitUsageByOnce(false);
        this.getModes().setChooseText("choose one that hasn't been chosen &mdash;");
        setTriggerPhrase("Whenever an opponent casts a spell with mana value of the chosen quality, ");
    }

    private GollumRiddleMasterTriggeredAbility(final GollumRiddleMasterTriggeredAbility ability) {
        super(ability);
    }

    @Override
    public GollumRiddleMasterTriggeredAbility copy() {
        return new GollumRiddleMasterTriggeredAbility(this);
    }

    @Override
    public boolean checkEventType(GameEvent event, Game game) {
        return event.getType() == GameEvent.EventType.SPELL_CAST;
    }

    @Override
    public boolean checkTrigger(GameEvent event, Game game) {
        if (!game.getOpponents(getControllerId()).contains(event.getPlayerId())) {
            return false;
        }
        Permanent gollum = getSourcePermanentIfItStillExists(game);
        Spell spell = game.getSpell(event.getTargetId());
        if (gollum == null || spell == null) {
            return false;
        }
        Object chosen = game.getState().getValue(GollumRiddleMaster.key(getSourceId()));
        if (chosen == null) {
            return false;
        }
        boolean even = spell.getManaValue() % 2 == 0;
        return GollumRiddleMaster.EVEN.equals(chosen) == even;
    }
}
